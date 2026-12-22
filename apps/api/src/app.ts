import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import { runDetection, type Finding, type FindingStatus, type Severity, type DetectorType, canTransition } from "@ghostline/core";
import { PostgresClient, SqlRepository, SqliteClient, StorageError, type Scope, type SqlClient } from "@ghostline/storage";
import { ActionService, ActionError, MembershipPolicy, type Role } from "@ghostline/actions";
import { REDETECT_SUPPORTED_RULES } from "@ghostline/connectors";
import { SyntheticSource } from "./demo/synthetic-source.js";
import { applyPatch, loadSettings, parseDetectionPatch, saveSettings, type AppSettings } from "./settings.js";
import { randomUUID } from "node:crypto";

export const DEMO_WORKSPACE = "ws-demo";

export interface AppOptions {
  /** SQLite database file. Used when databaseUrl is not set. Use ":memory:" only for tests. */
  dbPath: string;
  /** PostgreSQL connection string. When set, the API stores everything in PostgreSQL. */
  databaseUrl?: string;
  /** PostgreSQL schema to use (tests isolate runs this way). Defaults to the connection's search path. */
  databaseSchema?: string;
  /** Directory for synthetic source state and settings. */
  dataDir?: string;
  /** "development" enables the header-based development identity. "production" disables it. */
  env?: "development" | "production";
  now?: () => Date;
  logger?: boolean;
}

/** Development identities. Never used when env is production. */
export const DEV_MEMBERS: Record<string, readonly Role[]> = {
  "demo-alice": ["proposer"],
  "demo-bob": ["approver"],
  "demo-dave": ["executor"],
  "demo-carol": ["viewer"],
  "demo-pat": ["proposer", "approver"],
};

const SEVERITIES: readonly Severity[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];
const STATUSES: readonly FindingStatus[] = ["OPEN", "INVESTIGATING", "NEEDS_RECHECK", "CONFIRMED", "DISMISSED", "RESOLVED"];
const DETECTORS: readonly DetectorType[] = ["REALITY_GAP", "HIDDEN_DEPENDENCY", "KNOWLEDGE_ISLAND", "SILENT_RISK"];

const ProposeBody = z
  .object({
    findingId: z.string().min(1).max(256),
    operation: z.enum(["ADD_EVIDENCE_COMMENT", "PROPOSE_BLOCKER"]),
    target: z.object({ issueId: z.string().min(1), issueKey: z.string().min(1), projectKey: z.string().min(1) }),
    blocker: z.object({ issueId: z.string().min(1), issueKey: z.string().min(1) }).optional(),
  })
  .strict();
const RejectBody = z.object({ reason: z.string().min(1).max(500) }).strict();

export interface GhostlineApp {
  app: FastifyInstance;
  repo: SqlRepository;
  source: SyntheticSource;
  close(): Promise<void>;
  seed(): Promise<{ findings: number; relationships: number }>;
}

export async function buildApp(opts: AppOptions): Promise<GhostlineApp> {
  const env = opts.env ?? "development";
  const now = opts.now ?? (() => new Date());
  const dataDir = opts.dataDir;
  const sourceFile = dataDir ? `${dataDir}/synthetic-source.json` : undefined;
  const settingsFile = dataDir ? `${dataDir}/settings.json` : undefined;

  const client: SqlClient = opts.databaseUrl
    ? PostgresClient.fromUrl(opts.databaseUrl, opts.databaseSchema)
    : new SqliteClient(opts.dbPath);
  const repo = new SqlRepository(client);
  await repo.migrate();
  await repo.ensureWorkspace({
    id: DEMO_WORKSPACE,
    name: "Synthetic demo organization",
    platform: "jira",
    installationId: "synthetic-demo",
    createdAt: now(),
  });
  const scope: Scope = { workspaceId: DEMO_WORKSPACE };

  const source = SyntheticSource.open(sourceFile, now());
  let settings: AppSettings = loadSettings(settingsFile);

  const policy = new MembershipPolicy({ [DEMO_WORKSPACE]: DEV_MEMBERS }, { requireSeparation: true });
  const redetect = async (s: Scope, findingId: string) => {
    const stored = await repo.getFinding(s, findingId);
    if (!stored) return { stillActive: false, reason: "finding not found" };
    if (!REDETECT_SUPPORTED_RULES.includes(stored.finding.ruleId)) {
      return { stillActive: false, reason: `re-detection is not available for ${stored.finding.ruleId}; execution is blocked` };
    }
    const out = runDetection(source.snapshot(now()), { config: settings.detection });
    const again = out.findings.some((f) => f.finding.id === findingId && f.finding.status === "OPEN");
    return again ? { stillActive: true } : { stillActive: false, reason: "fresh detection no longer produces this finding" };
  };
  const actions = new ActionService({
    repo,
    reader: source,
    writer: source,
    policy,
    clock: now,
    newId: () => randomUUID(),
    redetect,
  });

  const audit = (
    actorId: string,
    actionType: string,
    outcome: "SUCCESS" | "FAILURE" | "REJECTED" | "DENIED",
    targetId: string,
    metadata: Record<string, unknown>,
  ) =>
    repo.appendAudit(scope, {
      id: randomUUID(),
      workspaceId: DEMO_WORKSPACE,
      actorId,
      actionType,
      targetId,
      timestamp: now(),
      outcome,
      metadata,
    });

  async function seed(): Promise<{ findings: number; relationships: number }> {
    const snap = source.snapshot(now());
    const out = runDetection(snap, { config: settings.detection });
    for (const f of out.findings) await repo.upsertFinding(scope, f.finding, f.evidence);
    for (const l of snap.links) {
      await repo.upsertRelationship(scope, {
        id: l.id,
        sourceNodeId: l.sourceIssueId,
        targetNodeId: l.targetIssueId,
        relationshipType: "BLOCKS",
        sourcePlatform: "jira",
        evidenceReference: l.id,
      });
    }
    await audit("system", "DEMO_SEED", "SUCCESS", DEMO_WORKSPACE, { findings: out.findings.length, dataset: "SYNTHETIC" });
    return { findings: out.findings.length, relationships: snap.links.length };
  }

  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 64 * 1024 });
  // Identity is checked for every route. The hook is on the root instance, so no route can bypass it.
  app.addHook("preHandler", async (req, reply) => {
    if (req.url === "/api/health" || !req.url.startsWith("/api/")) return;
    if (env === "production")
      return reply.code(401).send({ error: "UNAUTHENTICATED", message: "Development authentication is disabled in production" });
    const user = req.headers["x-ghostline-user"];
    if (typeof user !== "string" || !DEV_MEMBERS[user]) {
      return reply.code(401).send({ error: "UNAUTHENTICATED", message: "A known development user header is required" });
    }
    (req as FastifyRequest & { actor: string }).actor = user;
  });

  return buildRoutes(app, {
    env,
    repo,
    source,
    actions,
    scope,
    now,
    audit,
    seed,
    getSettings: () => settings,
    setSettings: (s: AppSettings) => {
      settings = s;
      saveSettings(settingsFile, s);
    },
    resetSource: () => source.reset(now()),
    applyPatch,
  });
}

interface Ctx {
  env: "development" | "production";
  repo: SqlRepository;
  source: SyntheticSource;
  actions: ActionService;
  scope: Scope;
  now: () => Date;
  audit: (...a: [string, string, "SUCCESS" | "FAILURE" | "REJECTED" | "DENIED", string, Record<string, unknown>]) => Promise<void>;
  seed: () => Promise<{ findings: number; relationships: number }>;
  getSettings: () => AppSettings;
  setSettings: (s: AppSettings) => void;
  resetSource: () => void;
  applyPatch: typeof applyPatch;
}

const actorOf = (req: FastifyRequest): string => (req as FastifyRequest & { actor?: string }).actor ?? "anonymous";
/** Role check on the identity resolved from the request header, never on request body or query data. */
const hasAnyRole = (req: FastifyRequest, roles: readonly string[]): boolean => {
  const held = DEV_MEMBERS[actorOf(req)] ?? [];
  return held.includes("admin") || roles.some((r) => held.includes(r as Role));
};
const forbid = (reply: FastifyReply, message: string) => reply.code(403).send({ error: "FORBIDDEN", message });

function sendError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof z.ZodError)
    return reply.code(400).send({
      error: "VALIDATION_FAILED",
      message: "Request is invalid",
      issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  if (err instanceof ActionError) {
    const map: Record<string, number> = { UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_FOUND: 404, DUPLICATE: 409 };
    return reply.code(map[err.code] ?? 422).send({ error: err.code, message: err.message });
  }
  if (err instanceof StorageError) {
    const map: Record<string, number> = { NOT_FOUND: 404, CROSS_WORKSPACE_WRITE: 403, INVALID_RECORD: 422 };
    return reply.code(map[err.code] ?? 500).send({ error: err.code, message: err.message });
  }
  return reply.code(500).send({ error: "INTERNAL", message: "An unexpected error occurred" });
}

function buildRoutes(app: FastifyInstance, c: Ctx): GhostlineApp {
  const { repo, source, actions, scope } = c;

  app.get("/api/health", async () => ({ status: "ok", dataset: "SYNTHETIC", env: c.env }));

  app.get("/api/session", async (req, reply) => {
    try {
      const user = actorOf(req);
      return {
        user,
        workspace: { id: DEMO_WORKSPACE, name: "Synthetic demo organization" },
        dataset: "SYNTHETIC",
        env: c.env,
        roles: DEV_MEMBERS[user] ?? [],
      };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/overview", async (_req, reply) => {
    try {
      const findings = await repo.listFindings(scope);
      const count = <K extends string>(keys: readonly K[], pick: (f: Finding) => string) =>
        Object.fromEntries(keys.map((k) => [k, findings.filter((f) => pick(f) === k).length])) as Record<K, number>;
      const actions2 = await repo.listActions(scope);
      const audit = await repo.listAudit(scope);
      const snap = source.snapshot(c.now());
      const blockingChains = findings.filter((f) => f.ruleId === "HD-003").length;
      return {
        dataset: "SYNTHETIC",
        projects: snap.projects.length,
        issues: snap.issues.length,
        openIssues: snap.issues.filter((i) => i.statusCategory !== "DONE").length,
        dependencyLinks: snap.links.length,
        findingsTotal: findings.length,
        findingsBySeverity: count(SEVERITIES, (f) => f.severity),
        findingsByDetector: count(DETECTORS, (f) => f.detectorType),
        findingsByStatus: count(STATUSES, (f) => f.status),
        crossProjectChains: blockingChains,
        actionsByStatus: Object.fromEntries(
          ["PENDING", "APPROVED", "REJECTED", "EXECUTING", "EXECUTED", "FAILED", "UNKNOWN"].map((s) => [
            s,
            actions2.filter((a) => a.approvalStatus === s).length,
          ]),
        ),
        auditEvents: audit.length,
        topFindings: findings
          .slice()
          .sort((a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) || a.id.localeCompare(b.id))
          .slice(0, 5)
          .map((f) => ({ id: f.id, ruleId: f.ruleId, severity: f.severity, summary: f.summary, status: f.status })),
      };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/findings", async (req, reply) => {
    try {
      const q = z
        .object({
          detector: z.enum(DETECTORS as [DetectorType, ...DetectorType[]]).optional(),
          severity: z.enum(SEVERITIES as [Severity, ...Severity[]]).optional(),
          status: z.enum(STATUSES as [FindingStatus, ...FindingStatus[]]).optional(),
          q: z.string().max(200).optional(),
          sort: z.enum(["severity", "freshness"]).default("severity"),
        })
        .parse(req.query);
      let list = await repo.listFindings(scope, {
        ...(q.status ? { status: q.status } : {}),
        ...(q.detector ? { detectorType: q.detector } : {}),
      });
      if (q.severity) list = list.filter((f) => f.severity === q.severity);
      if (q.q) {
        const needle = q.q.toLowerCase();
        list = list.filter((f) => `${f.summary} ${f.ruleId} ${f.explanation}`.toLowerCase().includes(needle));
      }
      list.sort(
        q.sort === "freshness"
          ? (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id)
          : (a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) || a.id.localeCompare(b.id),
      );
      return { items: list, total: list.length };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get<{ Params: { id: string } }>("/api/findings/:id", async (req, reply) => {
    try {
      const stored = await repo.getFinding(scope, req.params.id);
      if (!stored) return reply.code(404).send({ error: "NOT_FOUND", message: "Finding not found" });
      const actionList = await repo.listActions(scope, { findingId: req.params.id });
      const snap = source.snapshot(c.now());
      const cited = [...new Set(stored.evidence.map((e) => e.sourceId))].map((id) => {
        const issue = snap.issues.find((i) => i.id === id);
        return issue
          ? {
              id,
              key: issue.key,
              status: issue.status,
              statusCategory: issue.statusCategory,
              projectKey: snap.projects.find((p) => p.id === issue.projectId)?.key ?? null,
            }
          : { id, key: null };
      });
      return {
        finding: stored.finding,
        evidence: stored.evidence,
        cited,
        actions: actionList,
        rule: { id: stored.finding.ruleId, version: stored.finding.ruleVersion },
      };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Params: { id: string } }>("/api/findings/:id/status", async (req, reply) => {
    if (!hasAnyRole(req, ["proposer", "approver"])) return forbid(reply, "Your role cannot change investigation status");
    try {
      const body = z
        .object({ status: z.enum(STATUSES as [FindingStatus, ...FindingStatus[]]) })
        .strict()
        .parse(req.body);
      const stored = await repo.getFinding(scope, req.params.id);
      if (!stored) return reply.code(404).send({ error: "NOT_FOUND", message: "Finding not found" });
      const from = stored.finding.status;
      if (from !== body.status && !canTransition(from, body.status)) {
        return reply.code(422).send({ error: "INVALID_TRANSITION", message: `Cannot move a finding from ${from} to ${body.status}` });
      }
      await repo.updateFindingStatus(scope, req.params.id, body.status, c.now());
      await c.audit(actorOf(req), "FINDING_STATUS_CHANGED", "SUCCESS", req.params.id, { from, to: body.status });
      return (await repo.getFinding(scope, req.params.id))?.finding;
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/graph", async (req, reply) => {
    try {
      const focus = z.object({ issueKey: z.string().max(32).optional() }).parse(req.query).issueKey;
      const snap = source.snapshot(c.now());
      const findings = await repo.listFindings(scope);
      const involvedIn = new Map<string, string[]>();
      for (const f of findings) {
        for (const e of (await repo.getFinding(scope, f.id))?.evidence ?? []) {
          const list = involvedIn.get(e.sourceId) ?? [];
          list.push(f.id);
          involvedIn.set(e.sourceId, list);
        }
      }
      const nodes = snap.issues.map((i) => ({
        id: i.id,
        key: i.key,
        label: i.key,
        summary: i.summary,
        status: i.status,
        statusCategory: i.statusCategory,
        projectKey: snap.projects.find((p) => p.id === i.projectId)?.key ?? null,
        priority: i.priority,
        isRelease: i.issueType === "Release",
        findingIds: involvedIn.get(i.id) ?? [],
      }));
      const edges = snap.links.map((l) => ({ id: l.id, source: l.sourceIssueId, target: l.targetIssueId, type: l.linkType }));
      if (focus) {
        const center = nodes.find((n) => n.key === focus);
        if (!center) return reply.code(404).send({ error: "NOT_FOUND", message: "Issue not found in the dataset" });
        const reach = new Set<string>([center.id]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const e of edges) {
            if (reach.has(e.source) !== reach.has(e.target)) {
              reach.add(e.source);
              reach.add(e.target);
              grew = true;
            }
          }
        }
        return {
          dataset: "SYNTHETIC",
          focus,
          nodes: nodes.filter((n) => reach.has(n.id)),
          edges: edges.filter((e) => reach.has(e.source) && reach.has(e.target)),
        };
      }
      return { dataset: "SYNTHETIC", nodes, edges };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post("/api/actions", async (req, reply) => {
    try {
      const body = ProposeBody.parse(req.body);
      const { action, created } = await actions.propose(scope, { id: actorOf(req) }, body);
      return reply.code(created ? 201 : 200).send({ action, created });
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/actions", async (req, reply) => {
    try {
      const q = z.object({ findingId: z.string().max(256).optional() }).parse(req.query);
      const items = await actions.listProposals(scope, q.findingId ? { findingId: q.findingId } : {});
      return { items, total: items.length };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get<{ Params: { id: string } }>("/api/actions/:id", async (req, reply) => {
    try {
      const action = await actions.getProposal(scope, req.params.id);
      if (!action) return reply.code(404).send({ error: "NOT_FOUND", message: "Action not found" });
      return action;
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Params: { id: string } }>("/api/actions/:id/approve", async (req, reply) => {
    try {
      return await actions.approve(scope, { id: actorOf(req) }, req.params.id);
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Params: { id: string } }>("/api/actions/:id/reject", async (req, reply) => {
    try {
      const body = RejectBody.parse(req.body);
      return await actions.reject(scope, { id: actorOf(req) }, req.params.id, body.reason);
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Params: { id: string } }>("/api/actions/:id/execute", async (req, reply) => {
    try {
      return await actions.execute(scope, { id: actorOf(req) }, req.params.id);
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/audit", async (req, reply) => {
    try {
      const q = z
        .object({ targetId: z.string().max(256).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) })
        .parse(req.query);
      const all = await repo.listAudit(scope, q.targetId ? { targetId: q.targetId } : {});
      const items = all.slice(-q.limit).reverse();
      return { items, total: all.length, immutable: true };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/settings", async () => ({
    dataset: "SYNTHETIC",
    detection: c.getSettings().detection,
    integrations: {
      jira: {
        mode: "SYNTHETIC",
        configured: false,
        note: "No Jira site is connected. Set JIRA_SITE_URL and credentials to connect a real site.",
      },
      confluence: {
        mode: "SYNTHETIC",
        configured: false,
        approvalLabel: null,
        note: "Approval is only recognised through an explicitly configured label.",
      },
    },
  }));

  app.put("/api/settings/detection", async (req, reply) => {
    if (!hasAnyRole(req, ["approver"])) return forbid(reply, "Only approvers can change detector configuration");
    try {
      const patch = parseDetectionPatch(req.body);
      const next = c.applyPatch(c.getSettings(), patch);
      c.setSettings(next);
      await c.audit(actorOf(req), "SETTINGS_UPDATED", "SUCCESS", DEMO_WORKSPACE, { keys: Object.keys(patch) });
      return { detection: next.detection };
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("Invalid detection config")) {
        return reply.code(422).send({ error: "INVALID_CONFIG", message: e.message });
      }
      return sendError(reply, e);
    }
  });

  app.post("/api/demo/seed", async (req, reply) => {
    if (c.env === "production") return reply.code(404).send({ error: "NOT_FOUND", message: "Not available" });
    if (!hasAnyRole(req, ["approver"])) return forbid(reply, "Only approvers can seed the synthetic demo");
    try {
      const result = await c.seed();
      return { seeded: result, dataset: "SYNTHETIC" };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Body: { issueKey: string; status: string; statusCategory: "TODO" | "IN_PROGRESS" | "DONE" } }>(
    "/api/demo/mutate",
    async (req, reply) => {
      if (c.env === "production") return reply.code(404).send({ error: "NOT_FOUND", message: "Not available" });
      if (!hasAnyRole(req, ["approver"])) return forbid(reply, "Only approvers can change the synthetic source");
      try {
        const body = z
          .object({
            issueKey: z.string().min(1).max(32),
            status: z.string().min(1).max(64),
            statusCategory: z.enum(["TODO", "IN_PROGRESS", "DONE"]),
          })
          .strict()
          .parse(req.body);
        const ok = source.mutateIssue(body.issueKey, { status: body.status, statusCategory: body.statusCategory }, c.now());
        if (!ok) return reply.code(404).send({ error: "NOT_FOUND", message: "Synthetic issue not found" });
        await c.audit(actorOf(req), "DEMO_SOURCE_CHANGED", "SUCCESS", body.issueKey, { status: body.status });
        return { updated: body.issueKey, dataset: "SYNTHETIC" };
      } catch (e) {
        return sendError(reply, e);
      }
    },
  );

  app.post("/api/demo/reset", async (req, reply) => {
    if (c.env === "production") return reply.code(404).send({ error: "NOT_FOUND", message: "Not available" });
    if (!hasAnyRole(req, ["approver"])) return forbid(reply, "Only approvers can reset the synthetic demo");
    c.resetSource();
    return { reset: true, dataset: "SYNTHETIC" };
  });

  return {
    app,
    repo,
    source,
    close: async () => {
      await app.close();
      await repo.close();
    },
    seed: c.seed,
  };
}
