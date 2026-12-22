import {
  DEFAULT_DETECTION_CONFIG,
  runDetection,
  validateDetectionConfig,
  type CommentRecord,
  type DetectionConfig,
  type Evidence,
  type Finding,
  type IssueLinkRecord,
  type IssueRecord,
  type ProjectRecord,
  type RecordAccess,
  type SourceSnapshot,
} from "@ghostline/core";
import type { Scope } from "@ghostline/storage";
import type { JiraClient, JiraIssue } from "./jira.js";

/**
 * Rules whose inputs this module can rebuild from Jira. Anything else fails closed.
 * RG-003 needs linked Confluence documents and approval configuration. KI-* needs activity history.
 * Neither is rebuilt here, so a write for those findings is refused.
 */
export const REDETECT_SUPPORTED_RULES: readonly string[] = ["RG-001", "RG-002", "HD-001", "HD-002", "HD-003", "SR-001", "SR-002", "SR-003"];

export type SnapshotBuild = { ok: true; snapshot: SourceSnapshot } | { ok: false; reason: string };

const isBlocks = (typeName: string): boolean => typeName === "Blocks";

function toIssueRecord(i: JiraIssue): IssueRecord {
  return {
    id: i.id,
    key: i.key,
    projectId: i.projectId,
    issueType: i.issueType,
    summary: i.summary,
    status: i.status,
    statusCategory: i.statusCategory,
    priority: i.priority,
    labels: i.labels,
    ...(i.parentId !== undefined ? { parentId: i.parentId } : {}),
    ...(i.assigneeId !== undefined ? { assigneeId: i.assigneeId } : {}),
    updatedAt: i.updatedAt,
  };
}

/**
 * Rebuilds a normalized snapshot from live Jira data for the given issues, their children, their link
 * endpoints and their comments. Everything is read through the same permission-aware client used for
 * execution. Records the user cannot see are left out, so the detector cannot see them either.
 *
 * Known gaps, which fail closed: issue descriptions are not fetched, so description-only SR findings will
 * not reproduce; activity history is not fetched; document links are not fetched.
 */
export async function buildFreshSnapshot(
  jira: JiraClient,
  workspaceId: string,
  issueIds: readonly string[],
  now: Date,
): Promise<SnapshotBuild> {
  const records = new Map<string, JiraIssue>();
  for (const id of issueIds) {
    const issue = await jira.getIssue(id);
    if (!issue) return { ok: false, reason: "an evidence record is no longer accessible" };
    records.set(issue.id, issue);
  }

  if (records.size > 0) {
    const keys = [...records.values()].map((i) => i.key).sort();
    const children = await jira.searchIssues(`parent in (${keys.join(",")})`);
    for (const c of children) records.set(c.id, c);
  }

  // Link endpoints that are not visible are left out. That can only remove a link-based finding,
  // and a removed finding blocks execution.
  for (const issue of [...records.values()]) {
    for (const l of issue.links ?? []) {
      if (records.has(l.otherIssueId)) continue;
      const other = await jira.getIssue(l.otherIssueId);
      if (other) records.set(other.id, other);
    }
  }

  const issues = [...records.values()].map(toIssueRecord).sort((a, b) => a.id.localeCompare(b.id));
  const projectsById = new Map<string, ProjectRecord>();
  for (const i of records.values()) {
    if (!projectsById.has(i.projectId)) projectsById.set(i.projectId, { id: i.projectId, key: i.projectKey, name: i.projectKey });
  }

  const links = new Map<string, IssueLinkRecord>();
  for (const issue of records.values()) {
    for (const l of issue.links ?? []) {
      if (!records.has(l.otherIssueId) || links.has(l.id)) continue;
      const [sourceIssueId, targetIssueId] = l.direction === "OUTWARD" ? [issue.id, l.otherIssueId] : [l.otherIssueId, issue.id];
      links.set(l.id, {
        id: l.id,
        linkType: isBlocks(l.typeName) ? "BLOCKS" : "RELATES_TO",
        sourceIssueId,
        targetIssueId,
        updatedAt: issue.updatedAt,
      });
    }
  }

  const comments: CommentRecord[] = [];
  for (const issue of records.values()) {
    const list = await jira.listComments(issue.key);
    // Comments not visible: detectors that depend on them will not reproduce the finding, so execution is blocked.
    if (list === null) continue;
    for (const c of list) comments.push({ id: c.id, issueId: issue.id, body: c.text, updatedAt: issue.updatedAt });
  }

  const access: Record<string, RecordAccess> = {};
  const visible: RecordAccess = { workspaceId, verifiable: true, accessible: true };
  for (const i of issues) access[i.id] = visible;
  for (const c of comments) access[c.id] = visible;
  for (const l of links.values()) access[l.id] = visible;

  return {
    ok: true,
    snapshot: {
      workspaceId,
      now,
      projects: [...projectsById.values()],
      issues,
      comments,
      links: [...links.values()],
      documents: [],
      activity: [],
      restrictedIssueKeys: [],
      access,
    },
  };
}

export interface RedetectResult {
  stillActive: boolean;
  reason?: string;
}

export interface FreshDetectionOptions {
  jira: JiraClient;
  workspaceId: string;
  /** Must match the configuration used to produce the original finding. */
  config?: Partial<DetectionConfig>;
  now?: () => Date;
  loadFinding: (scope: Scope, findingId: string) => Promise<{ finding: Finding; evidence: Evidence[] } | null>;
}

/**
 * Returns the redetect hook for ActionService. Before every approved write it:
 *  1. refuses rules and evidence types it cannot rebuild (fail closed);
 *  2. refetches the cited Jira records through the acting permissions;
 *  3. reruns the detector on that snapshot;
 *  4. allows the write only if the same finding id is produced again with status OPEN.
 * Any error during this process blocks the write. Errors never allow a write through.
 */
export function createRedetectHook(opts: FreshDetectionOptions): (scope: Scope, findingId: string) => Promise<RedetectResult> {
  const config = validateDetectionConfig({ ...DEFAULT_DETECTION_CONFIG, ...opts.config });
  const blocked = (reason: string): RedetectResult => ({ stillActive: false, reason });
  return async (scope, findingId) => {
    try {
      if (scope.workspaceId !== opts.workspaceId) return blocked("workspace mismatch");
      const stored = await opts.loadFinding(scope, findingId);
      if (!stored) return blocked("finding not found");
      const { finding, evidence } = stored;
      if (!REDETECT_SUPPORTED_RULES.includes(finding.ruleId)) {
        return blocked(`re-detection is not available for ${finding.ruleId}; execution is blocked`);
      }
      if (evidence.some((e) => e.sourceType !== "JIRA_ISSUE" && e.sourceType !== "JIRA_COMMENT" && e.sourceType !== "JIRA_LINK")) {
        return blocked("evidence source type cannot be re-detected; execution is blocked");
      }
      const issueIds = [...new Set(evidence.filter((e) => e.sourceType === "JIRA_ISSUE").map((e) => e.sourceId))].sort();
      const built = await buildFreshSnapshot(opts.jira, opts.workspaceId, issueIds, (opts.now ?? (() => new Date()))());
      if (!built.ok) return blocked(built.reason);
      const out = runDetection(built.snapshot, { config });
      const again = out.findings.some((f) => f.finding.id === finding.id && f.finding.status === "OPEN");
      return again ? { stillActive: true } : blocked("fresh detection no longer produces this finding");
    } catch {
      return blocked("re-detection could not complete; execution is blocked");
    }
  };
}
