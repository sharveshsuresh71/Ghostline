/**
 * Forge resolver logic. Pure with respect to the platform: storage, the Jira client and the clock are injected,
 * so the same code is tested against SQLite and a fake Jira site, and bound to Forge SQL and the native
 * Jira request transport only in src/index.ts.
 */
import { runDetection, type Finding } from "@ghostline/core";
import { ActionError, type Actor } from "@ghostline/actions";
import type { Scope, StorageRepository } from "@ghostline/storage";
import { buildFreshSnapshot, type JiraClient, actorFromForgeInvocation, type ForgeInvocationContext } from "@ghostline/connectors";

export interface ForgeDeps {
  repo: StorageRepository;
  jira: JiraClient;
  now?: () => Date;
}

/** Context fields the Forge runtime passes to resolvers. Only accountId and cloudId are trusted. */
export interface ResolverContext extends ForgeInvocationContext {
  accountId?: unknown;
  cloudId?: unknown;
}

export interface Caller {
  actor: Actor;
  scope: Scope;
}

/**
 * Derives the caller and the workspace from the platform context. The workspace is the Jira site (cloudId),
 * so one site can never read or change another site's findings. The request body is never consulted.
 */
export async function callerFrom(deps: ForgeDeps, ctx: ResolverContext): Promise<Caller> {
  const actor = actorFromForgeInvocation(ctx);
  if (typeof ctx.cloudId !== "string" || !/^[A-Za-z0-9:_-]{1,128}$/.test(ctx.cloudId)) {
    throw new ActionError("A Jira site context is required", "UNAUTHENTICATED");
  }
  const workspaceId = `forge:${ctx.cloudId}`;
  await deps.repo.ensureWorkspace({
    id: workspaceId,
    name: "Jira site",
    platform: "jira",
    installationId: ctx.cloudId,
    createdAt: (deps.now ?? (() => new Date()))(),
  });
  return { actor, scope: { workspaceId } };
}

export function createHandlers(deps: ForgeDeps) {
  const now = deps.now ?? (() => new Date());

  return {
    /** Live scan of one Jira project. Reads through the caller's Jira permissions, then stores findings. */
    async scanProject(ctx: ResolverContext, payload: { projectKey: string }) {
      const caller = await callerFrom(deps, ctx);
      const key = String(payload?.projectKey ?? "");
      if (!/^[A-Z][A-Z0-9_]{1,31}$/.test(key)) throw new ActionError("A valid Jira project key is required", "NOT_ELIGIBLE");
      const issues = await deps.jira.searchIssues(`project = "${key}"`);
      const built = await buildFreshSnapshot(
        deps.jira,
        caller.scope.workspaceId,
        issues.map((i) => i.id),
        now(),
      );
      if (!built.ok) return { stored: 0, reason: "some records are not accessible to you; no findings were stored for them" };
      const out = runDetection(built.snapshot);
      for (const f of out.findings) await deps.repo.upsertFinding(caller.scope, f.finding, f.evidence);
      return { stored: out.findings.length, rejected: out.rejected.length, excluded: out.excluded.length };
    },

    async overview(ctx: ResolverContext) {
      const caller = await callerFrom(deps, ctx);
      const findings = await deps.repo.listFindings(caller.scope);
      const by = (pick: (f: Finding) => string) =>
        findings.reduce<Record<string, number>>((acc, f) => {
          const k = pick(f);
          acc[k] = (acc[k] ?? 0) + 1;
          return acc;
        }, {});
      return {
        dataset: "LIVE",
        findingsTotal: findings.length,
        findingsBySeverity: by((f) => f.severity),
        findingsByDetector: by((f) => f.detectorType),
        findingsByStatus: by((f) => f.status),
      };
    },

    async listFindings(ctx: ResolverContext) {
      const caller = await callerFrom(deps, ctx);
      const items = await deps.repo.listFindings(caller.scope);
      return {
        items: items.map((f) => ({
          id: f.id,
          ruleId: f.ruleId,
          severity: f.severity,
          status: f.status,
          summary: f.summary,
          detectorType: f.detectorType,
        })),
      };
    },

    async getFinding(ctx: ResolverContext, payload: { id: string }) {
      const caller = await callerFrom(deps, ctx);
      const stored = await deps.repo.getFinding(caller.scope, String(payload?.id ?? ""));
      if (!stored) throw new ActionError("Finding not found", "NOT_FOUND");
      return { finding: stored.finding, evidence: stored.evidence };
    },
  };
}

export type Handlers = ReturnType<typeof createHandlers>;
