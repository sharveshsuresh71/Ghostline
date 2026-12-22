import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { z } from "zod";
import { runDetection, type Finding, type FindingStatus, type Severity, type DetectorType, canTransition } from "@ghostline/core";
import { AuthStore, PostgresClient, SqlRepository, SqliteClient, StorageError, type Scope, type SqlClient } from "@ghostline/storage";
import { ActionService, ActionError, MembershipPolicy } from "@ghostline/actions";
import { REDETECT_SUPPORTED_RULES } from "@ghostline/connectors";
import { SyntheticSource } from "./demo/synthetic-source.js";
import { applyPatch, loadSettings, parseDetectionPatch, saveSettings, type AppSettings } from "./settings.js";
import { randomUUID } from "node:crypto";
import { AuthError, ROLES, resolvePrincipal, type OidcConfig, type Principal, type Role } from "./auth.js";
import { ATLASSIAN_PROVIDER, registerAtlassianRoutes, validateAtlassianConfig, type AtlassianConfig } from "./atlassian.js";

export const DEMO_WORKSPACE = "ws-demo";
const DEMO_NAME = "Synthetic demo organization";
const SESSION_PATH = "/api/session";
const CALLBACK_PATH = "/api/integrations/atlassian/callback";
const SESSION_PATHS: ReadonlySet<string> = new Set([SESSION_PATH, "/api/workspaces"]);

export interface AppOptions {
  /** SQLite database file. Used when databaseUrl is not set. Use ":memory:" only for tests. */
  dbPath: string;
  /** PostgreSQL connection string. When set, the API stores everything in PostgreSQL. */
  databaseUrl?: string;
  /** PostgreSQL schema to use (tests isolate runs this way). Defaults to the connection's search path. */
  databaseSchema?: string;
  /** Directory for synthetic source state and settings. */
  dataDir?: string;
  /** "development" enables the header-based development identity. "production" requires real sign-in. */
  env?: "development" | "production";
  now?: () => Date;
  logger?: boolean;
  /** Bearer token verification for production. Required in production unless publicDemo is set. */
  oidc?: OidcConfig;
  /** Anonymous, read-only access to the synthetic demo workspace. No writes, no Atlassian routes. */
  publicDemo?: boolean;
  /** Exact origins allowed to call the API from a browser. Empty means no CORS headers at all. */
  corsOrigins?: string[];
  /** Requests per minute per client IP. */
  rateLimitMax?: number;
  /** Trust X-Forwarded-For. Enable only behind a proxy that sets it. */
  trustProxy?: boolean;
  /** Atlassian OAuth 2.0 configuration. Absent means the routes answer 503 NOT_CONFIGURED. */
  atlassian?: AtlassianConfig;
  /** Grants admin in the demo workspace to this subject at startup. Use once to bootstrap the first administrator. */
  bootstrapAdminSubject?: string;
  /** Tests only: replaces the global fetch used for Atlassian calls. */
  atlassianFetch?: typeof fetch;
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
const MemberBody = z.object({ userId: z.string().min(1).max(256), role: z.enum(ROLES as [Role, ...Role[]]) }).strict();

export interface GhostlineApp {
  app: FastifyInstance;
  repo: SqlRepository;
  store: AuthStore;
  source: SyntheticSource;
  close(): Promise<void>;
  seed(): Promise<{ findings: number; relationships: number }>;
}

type Snapshot = ReturnType<SyntheticSource["snapshot"]>;

export async function buildApp(opts: AppOptions): Promise<GhostlineApp> {
  const env = opts.env ?? "development";
  const publicDemo = opts.publicDemo === true;
  const now = opts.now ?? (() => new Date());
  const dataDir = opts.dataDir;

  // Fail closed: a production server without sign-in configuration does not start.
  if (env === "production" && !publicDemo && !opts.oidc) {
    throw new Error("Production mode requires sign-in configuration (OIDC issuer, audience and key source) or public demo mode");
  }
  if (opts.oidc && !opts.oidc.audience && !(opts.oidc.authorizedParties && opts.oidc.authorizedParties.length > 0)) {
    throw new Error("Sign-in configuration needs an audience, authorized parties, or both");
  }
  if (publicDemo && env !== "production") throw new Error("Public demo mode is only available in production configuration");
  if (publicDemo && opts.atlassian) throw new Error("Public demo mode must not be configured with Atlassian credentials");
  if (opts.atlassian) validateAtlassianConfig(opts.atlassian);

  const sourceFile = dataDir ? `${dataDir}/synthetic-source.json` : undefined;
  const settingsFile = dataDir ? `${dataDir}/settings.json` : undefined;

  const client: SqlClient = opts.databaseUrl
    ? PostgresClient.fromUrl(opts.databaseUrl, opts.databaseSchema)
    : new SqliteClient(opts.dbPath);
  const repo = new SqlRepository(client);
  await repo.migrate();
  const store = new AuthStore(client);
  await repo.ensureWorkspace({ id: DEMO_WORKSPACE, name: DEMO_NAME, platform: "jira", installationId: "synthetic-demo", createdAt: now() });
  if (opts.bootstrapAdminSubject) {
    await store.upsertMembership({ workspaceId: DEMO_WORKSPACE, userId: opts.bootstrapAdminSubject, role: "admin", now: now() });
  }

  const source = SyntheticSource.open(sourceFile, now());
  let settings: AppSettings = loadSettings(settingsFile);
  /** Only the demo workspace is backed by the synthetic source. Every other workspace sees no source data. */
  const connected = (workspaceId: string): boolean => workspaceId === DEMO_WORKSPACE;
  const EMPTY: Snapshot = { projects: [], issues: [], links: [], issueChildren: [] } as unknown as Snapshot;
  const snapshotFor = (workspaceId: string): Snapshot => (connected(workspaceId) ? source.snapshot(now()) : EMPTY);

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

  /** Built per request from the caller's own roles, so the policy can never carry another caller's rights. */
  const actionsFor = (p: Principal): ActionService =>
    new ActionService({
      repo,
      reader: source,
      writer: source,
      policy: new MembershipPolicy({ [p.workspaceId!]: { [p.userId]: [...p.roles] } }, { requireSeparation: true }),
      clock: now,
      newId: () => randomUUID(),
      redetect,
    });

  const audit = (
    workspaceId: string,
    actorId: string,
    actionType: string,
    outcome: "SUCCESS" | "FAILURE" | "REJECTED" | "DENIED",
    targetId: string,
    metadata: Record<string, unknown>,
  ) =>
    repo.appendAudit(
      { workspaceId },
      { id: randomUUID(), workspaceId, actorId, actionType, targetId, timestamp: now(), outcome, metadata },
    );

  async function seed(): Promise<{ findings: number; relationships: number }> {
    const snap = source.snapshot(now());
    const out = runDetection(snap, { config: settings.detection });
    for (const f of out.findings) await repo.upsertFinding({ workspaceId: DEMO_WORKSPACE }, f.finding, f.evidence);
    for (const l of snap.links) {
      await repo.upsertRelationship(
        { workspaceId: DEMO_WORKSPACE },
        {
          id: l.id,
          sourceNodeId: l.sourceIssueId,
          targetNodeId: l.targetIssueId,
          relationshipType: "BLOCKS",
          sourcePlatform: "jira",
          evidenceReference: l.id,
        },
      );
    }
    await audit(DEMO_WORKSPACE, "system", "DEMO_SEED", "SUCCESS", DEMO_WORKSPACE, { findings: out.findings.length, dataset: "SYNTHETIC" });
    return { findings: out.findings.length, relationships: snap.links.length };
  }

  const identity = {
    env,
    devUsers: DEV_MEMBERS,
    publicDemo,
    demoWorkspaceId: DEMO_WORKSPACE,
    ...(opts.oidc ? { oidc: opts.oidc } : {}),
    store,
    now,
  };

  const app = Fastify({
    bodyLimit: 64 * 1024,
    trustProxy: opts.trustProxy ?? false,
    // Request logs record only the path. The query string can carry the one-time OAuth authorization code.
    logger: opts.logger
      ? { serializers: { req: (req: { method: string; url?: string }) => ({ method: req.method, url: (req.url ?? "").split("?")[0] }) } }
      : false,
  });

  await app.register(helmet, { global: true });
  if (opts.corsOrigins && opts.corsOrigins.length > 0) {
    await app.register(cors, {
      origin: opts.corsOrigins,
      credentials: false,
      methods: ["GET", "POST", "PUT"],
      allowedHeaders: ["authorization", "content-type", "x-ghostline-workspace", "x-ghostline-user"],
    });
  }
  await app.register(rateLimit, { global: true, max: opts.rateLimitMax ?? 300, timeWindow: "1 minute" });

  app.addHook("onSend", async (req, reply, payload) => {
    if (req.url.startsWith("/api/")) reply.header("cache-control", "no-store");
    return payload;
  });

  // Identity is checked for every /api route, on the root instance, so no route can bypass it.
  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0] ?? "";
    if (!path.startsWith("/api/") || path === "/api/health" || path === CALLBACK_PATH) return;
    try {
      const principal = await resolvePrincipal(req, identity);
      if (principal.workspaceId === null && !SESSION_PATHS.has(path)) {
        return reply.code(400).send({ error: "WORKSPACE_REQUIRED", message: "Send the x-ghostline-workspace header" });
      }
      req.principal = principal;
    } catch (e) {
      if (e instanceof AuthError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  const principalOf = (req: FastifyRequest): Principal => {
    if (!req.principal) throw new AuthError(401, "UNAUTHENTICATED", "Sign-in is required");
    return req.principal;
  };
  const wsOf = (req: FastifyRequest): string => principalOf(req).workspaceId!;
  const scopeOf = (req: FastifyRequest): Scope => ({ workspaceId: wsOf(req) });
  const actorOf = (req: FastifyRequest): string => principalOf(req).userId;
  const hasAnyRole = (req: FastifyRequest, roles: readonly string[]): boolean => {
    const held = principalOf(req).roles as readonly string[];
    return held.includes("admin") || roles.some((r) => held.includes(r));
  };
  const forbid = (reply: FastifyReply, message: string) => reply.code(403).send({ error: "FORBIDDEN", message });
  const noSource = (reply: FastifyReply) =>
    reply.code(409).send({ error: "NO_SOURCE_CONNECTED", message: "No source is connected to this workspace" });
  const devOnly = (reply: FastifyReply) => reply.code(404).send({ error: "NOT_FOUND", message: "Not available" });

  function sendError(reply: FastifyReply, err: unknown): FastifyReply {
    if (err instanceof z.ZodError)
      return reply.code(400).send({
        error: "VALIDATION_FAILED",
        message: "Request is invalid",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    if (err instanceof AuthError) return reply.code(err.status).send({ error: err.code, message: err.message });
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

  app.get("/api/health", async () => ({ status: "ok", dataset: "SYNTHETIC", env }));

  app.get("/api/session", async (req, reply) => {
    try {
      const p = principalOf(req);
      const memberships =
        p.kind === "oidc" ? (await store.listMembershipsForUser(p.userId)).map((m) => ({ workspaceId: m.workspaceId, role: m.role })) : [];
      const ws = p.workspaceId;
      return {
        user: p.userId,
        authentication: p.kind,
        workspace: ws === null ? null : { id: ws, name: connected(ws) ? DEMO_NAME : ws },
        memberships,
        dataset: ws !== null && connected(ws) ? "SYNTHETIC" : "NONE",
        env,
        publicDemo,
        roles: p.roles,
      };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/workspaces", async (req, reply) => {
    try {
      const p = principalOf(req);
      const memberships = p.kind === "oidc" ? await store.listMembershipsForUser(p.userId) : [];
      return { items: memberships.map((m) => ({ workspaceId: m.workspaceId, role: m.role })), total: memberships.length };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Params: { id: string } }>("/api/workspaces/:id/members", async (req, reply) => {
    try {
      if (req.params.id !== wsOf(req)) return forbid(reply, "Not a member of this workspace");
      if (!hasAnyRole(req, ["admin"])) return forbid(reply, "Only administrators can manage members");
      const body = MemberBody.parse(req.body);
      await store.upsertMembership({ workspaceId: wsOf(req), userId: body.userId, role: body.role, now: now() });
      await audit(wsOf(req), actorOf(req), "MEMBERSHIP_SET", "SUCCESS", body.userId, { role: body.role });
      return reply.code(200).send({ workspaceId: wsOf(req), userId: body.userId, role: body.role });
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/overview", async (req, reply) => {
    try {
      const ws = wsOf(req);
      const findings = await repo.listFindings(scopeOf(req));
      const count = <K extends string>(keys: readonly K[], pick: (f: Finding) => string) =>
        Object.fromEntries(keys.map((k) => [k, findings.filter((f) => pick(f) === k).length])) as Record<K, number>;
      const actions2 = await repo.listActions(scopeOf(req));
      const auditEvents = await repo.listAudit(scopeOf(req));
      const snap = snapshotFor(ws);
      const blockingChains = findings.filter((f) => f.ruleId === "HD-003").length;
      return {
        dataset: connected(ws) ? "SYNTHETIC" : "NONE",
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
        auditEvents: auditEvents.length,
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
      let list = await repo.listFindings(scopeOf(req), {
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
      const stored = await repo.getFinding(scopeOf(req), req.params.id);
      if (!stored) return reply.code(404).send({ error: "NOT_FOUND", message: "Finding not found" });
      const actionList = await repo.listActions(scopeOf(req), { findingId: req.params.id });
      const snap = snapshotFor(wsOf(req));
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
      const stored = await repo.getFinding(scopeOf(req), req.params.id);
      if (!stored) return reply.code(404).send({ error: "NOT_FOUND", message: "Finding not found" });
      const from = stored.finding.status;
      if (from !== body.status && !canTransition(from, body.status)) {
        return reply.code(422).send({ error: "INVALID_TRANSITION", message: `Cannot move a finding from ${from} to ${body.status}` });
      }
      await repo.updateFindingStatus(scopeOf(req), req.params.id, body.status, now());
      await audit(wsOf(req), actorOf(req), "FINDING_STATUS_CHANGED", "SUCCESS", req.params.id, { from, to: body.status });
      return (await repo.getFinding(scopeOf(req), req.params.id))?.finding;
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/graph", async (req, reply) => {
    try {
      const ws = wsOf(req);
      const focus = z.object({ issueKey: z.string().max(32).optional() }).parse(req.query).issueKey;
      const snap = snapshotFor(ws);
      const findings = await repo.listFindings(scopeOf(req));
      const involvedIn = new Map<string, string[]>();
      for (const f of findings) {
        for (const e of (await repo.getFinding(scopeOf(req), f.id))?.evidence ?? []) {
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
      const dataset = connected(ws) ? "SYNTHETIC" : "NONE";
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
          dataset,
          focus,
          nodes: nodes.filter((n) => reach.has(n.id)),
          edges: edges.filter((e) => reach.has(e.source) && reach.has(e.target)),
        };
      }
      return { dataset, nodes, edges };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post("/api/actions", async (req, reply) => {
    try {
      const body = ProposeBody.parse(req.body);
      const { action, created } = await actionsFor(principalOf(req)).propose(scopeOf(req), { id: actorOf(req) }, body);
      return reply.code(created ? 201 : 200).send({ action, created });
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/actions", async (req, reply) => {
    try {
      const q = z.object({ findingId: z.string().max(256).optional() }).parse(req.query);
      const items = await repo.listActions(scopeOf(req), q.findingId ? { findingId: q.findingId } : {});
      return { items, total: items.length };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get<{ Params: { id: string } }>("/api/actions/:id", async (req, reply) => {
    try {
      const action = await actionsFor(principalOf(req)).getProposal(scopeOf(req), req.params.id);
      if (!action) return reply.code(404).send({ error: "NOT_FOUND", message: "Action not found" });
      return action;
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Params: { id: string } }>("/api/actions/:id/approve", async (req, reply) => {
    try {
      return await actionsFor(principalOf(req)).approve(scopeOf(req), { id: actorOf(req) }, req.params.id);
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Params: { id: string } }>("/api/actions/:id/reject", async (req, reply) => {
    try {
      const body = RejectBody.parse(req.body);
      return await actionsFor(principalOf(req)).reject(scopeOf(req), { id: actorOf(req) }, req.params.id, body.reason);
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Params: { id: string } }>("/api/actions/:id/execute", async (req, reply) => {
    // Execution writes to a source. Only the demo workspace has one connected in this build.
    if (!connected(wsOf(req))) return noSource(reply);
    try {
      return await actionsFor(principalOf(req)).execute(scopeOf(req), { id: actorOf(req) }, req.params.id);
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/audit", async (req, reply) => {
    try {
      const q = z
        .object({ targetId: z.string().max(256).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) })
        .parse(req.query);
      const all = await repo.listAudit(scopeOf(req), q.targetId ? { targetId: q.targetId } : {});
      const items = all.slice(-q.limit).reverse();
      return { items, total: all.length, immutable: true };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.get("/api/settings", async (req, reply) => {
    if (!connected(wsOf(req))) return noSource(reply);
    return {
      dataset: "SYNTHETIC",
      detection: settings.detection,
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
    };
  });

  app.put("/api/settings/detection", async (req, reply) => {
    if (!hasAnyRole(req, ["approver"])) return forbid(reply, "Only approvers can change detector configuration");
    if (!connected(wsOf(req))) return noSource(reply);
    try {
      const patch = parseDetectionPatch(req.body);
      const next = applyPatch(settings, patch);
      settings = next;
      saveSettings(settingsFile, next);
      await audit(DEMO_WORKSPACE, actorOf(req), "SETTINGS_UPDATED", "SUCCESS", DEMO_WORKSPACE, { keys: Object.keys(patch) });
      return { detection: next.detection };
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("Invalid detection config")) {
        return reply.code(422).send({ error: "INVALID_CONFIG", message: e.message });
      }
      return sendError(reply, e);
    }
  });

  app.post("/api/demo/seed", async (req, reply) => {
    if (env === "production") return devOnly(reply);
    if (!hasAnyRole(req, ["approver"])) return forbid(reply, "Only approvers can seed the synthetic demo");
    try {
      const result = await seed();
      return { seeded: result, dataset: "SYNTHETIC" };
    } catch (e) {
      return sendError(reply, e);
    }
  });

  app.post<{ Body: { issueKey: string; status: string; statusCategory: "TODO" | "IN_PROGRESS" | "DONE" } }>(
    "/api/demo/mutate",
    async (req, reply) => {
      if (env === "production") return devOnly(reply);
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
        const ok = source.mutateIssue(body.issueKey, { status: body.status, statusCategory: body.statusCategory }, now());
        if (!ok) return reply.code(404).send({ error: "NOT_FOUND", message: "Synthetic issue not found" });
        await audit(DEMO_WORKSPACE, actorOf(req), "DEMO_SOURCE_CHANGED", "SUCCESS", body.issueKey, { status: body.status });
        return { updated: body.issueKey, dataset: "SYNTHETIC" };
      } catch (e) {
        return sendError(reply, e);
      }
    },
  );

  app.post("/api/demo/reset", async (req, reply) => {
    if (env === "production") return devOnly(reply);
    if (!hasAnyRole(req, ["approver"])) return forbid(reply, "Only approvers can reset the synthetic demo");
    source.reset(now());
    return { reset: true, dataset: "SYNTHETIC" };
  });

  // Atlassian OAuth. Not registered in public demo mode, so those paths answer 404 there.
  if (!publicDemo) {
    registerAtlassianRoutes(app, {
      cfg: opts.atlassian,
      store,
      now,
      ...(opts.atlassianFetch ? { fetchImpl: opts.atlassianFetch } : {}),
      principalOf,
      hasRole: (req, roles) => hasAnyRole(req, roles),
      audit: (ws, actor, type, outcome, target, meta) => audit(ws, actor, type, outcome, target, meta).then(() => undefined),
      sendError,
    });
  }

  return {
    app,
    repo,
    store,
    source,
    close: async () => {
      await app.close();
      await repo.close();
    },
    seed,
  };
}

export { ATLASSIAN_PROVIDER };
