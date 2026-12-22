// Synthetic fixtures only. No real Atlassian data is used anywhere in this file.
import type {
  ActivityRecord,
  CommentRecord,
  DocumentRecord,
  IssueLinkRecord,
  IssueRecord,
  ProjectRecord,
  RecordAccess,
  SourceSnapshot,
} from "../../src/index.js";

export const NOW = new Date("2026-12-21T00:00:00.000Z");
const DAY_MS = 86_400_000;
export const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * DAY_MS);

export const PROJECTS: ProjectRecord[] = [
  { id: "p-rel", key: "REL", name: "Release Management" },
  { id: "p-sec", key: "SEC", name: "Security" },
  { id: "p-ops", key: "OPS", name: "Operations" },
];

type IssueInit = Pick<IssueRecord, "id" | "key" | "projectId"> & Partial<IssueRecord>;
export function issue(init: IssueInit): IssueRecord {
  return {
    issueType: "Task",
    summary: `${init.key} summary`,
    status: "In Progress",
    statusCategory: "IN_PROGRESS",
    priority: "MEDIUM",
    labels: [],
    updatedAt: NOW,
    ...init,
  };
}

export function doneIssue(init: IssueInit): IssueRecord {
  return issue({ status: "Done", statusCategory: "DONE", ...init });
}

export function link(
  init: Pick<IssueLinkRecord, "id" | "linkType" | "sourceIssueId" | "targetIssueId"> & Partial<IssueLinkRecord>,
): IssueLinkRecord {
  return { updatedAt: NOW, ...init };
}

export function comment(init: Pick<CommentRecord, "id" | "issueId" | "body"> & Partial<CommentRecord>): CommentRecord {
  return { updatedAt: NOW, ...init };
}

export function activity(init: Pick<ActivityRecord, "id" | "kind" | "targetId"> & Partial<ActivityRecord>): ActivityRecord {
  return { at: NOW, ...init };
}

export function doc(init: Pick<DocumentRecord, "id" | "title"> & Partial<DocumentRecord>): DocumentRecord {
  return { labels: [], linkedIssueIds: [], updatedAt: NOW, ...init };
}

export interface SnapshotParts {
  issues?: IssueRecord[];
  comments?: CommentRecord[];
  links?: IssueLinkRecord[];
  documents?: DocumentRecord[];
  activity?: ActivityRecord[];
  restrictedIssueKeys?: string[];
  /** Per-record overrides, keyed by record id. Unspecified records default to visible in workspace ws-1. */
  access?: Record<string, Partial<RecordAccess>>;
  workspaceId?: string;
  now?: Date;
}

/** Builds a snapshot where every record is verifiable and accessible unless overridden. */
export function snapshot(parts: SnapshotParts = {}): SourceSnapshot {
  const workspaceId = parts.workspaceId ?? "ws-1";
  const issues = parts.issues ?? [];
  const comments = parts.comments ?? [];
  const links = parts.links ?? [];
  const documents = parts.documents ?? [];
  const activityRecords = parts.activity ?? [];
  const ids = [...issues, ...comments, ...links, ...documents, ...activityRecords].map((r) => r.id);
  const access: Record<string, RecordAccess> = {};
  for (const id of ids) access[id] = { workspaceId, verifiable: true, accessible: true };
  for (const [id, override] of Object.entries(parts.access ?? {})) {
    access[id] = { ...(access[id] ?? { workspaceId, verifiable: true, accessible: true }), ...override };
  }
  return {
    workspaceId,
    now: parts.now ?? NOW,
    projects: PROJECTS,
    issues,
    comments,
    links,
    documents,
    activity: activityRecords,
    restrictedIssueKeys: parts.restrictedIssueKeys ?? [],
    access,
  };
}
