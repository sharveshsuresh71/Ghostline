/**
 * Normalized, platform-neutral source snapshot consumed by detectors.
 * Connectors (Jira, Confluence, ...) produce this shape. The core never calls platform APIs.
 * Optional fields are only present when the connector actually retrieved them.
 */
export type StatusCategory = "TODO" | "IN_PROGRESS" | "DONE";
export type Priority = "LOWEST" | "LOW" | "MEDIUM" | "HIGH" | "HIGHEST" | "UNKNOWN";
/** BLOCKS: source blocks target. DEPENDS_ON: source depends on target. RELATES_TO: non-blocking. */
export type LinkType = "BLOCKS" | "DEPENDS_ON" | "RELATES_TO";

export interface ProjectRecord {
  id: string;
  key: string;
  name: string;
}

export interface IssueRecord {
  id: string;
  key: string;
  projectId: string;
  issueType: string;
  summary: string;
  description?: string;
  status: string;
  statusCategory: StatusCategory;
  priority: Priority;
  labels: string[];
  /** Component names, when retrieved. */
  components?: string[];
  parentId?: string;
  /**
   * Assignee account id. undefined = field not retrieved (unknown). null = retrieved and unassigned.
   */
  assigneeId?: string | null;
  updatedAt: Date;
  sourceUrl?: string;
}

export interface CommentRecord {
  id: string;
  issueId: string;
  body: string;
  /** Undefined when the author is not attributable to a visible account. */
  authorId?: string;
  updatedAt: Date;
  sourceUrl?: string;
}

export interface IssueLinkRecord {
  id: string;
  linkType: LinkType;
  sourceIssueId: string;
  targetIssueId: string;
  updatedAt: Date;
}

export interface DocumentRecord {
  id: string;
  title: string;
  /** Undefined when the source does not expose an approval status. Never assumed. */
  status?: string;
  labels: string[];
  /** Issues this document is explicitly linked to (Confluence/Jira remote link). */
  linkedIssueIds: string[];
  updatedAt: Date;
  sourceUrl?: string;
}

/** A content change event (edit or transition) on an issue or document. Comments are separate. */
export interface ActivityRecord {
  id: string;
  kind: "EDIT" | "TRANSITION" | "COMMENT";
  targetId: string;
  /** Undefined when the actor is not attributable. Such events are never counted as a contributor. */
  actorId?: string;
  at: Date;
}

/** Access state for one source record, as observed by the connector for the current user. */
export interface RecordAccess {
  workspaceId: string;
  verifiable: boolean;
  accessible: boolean;
}

export interface SourceSnapshot {
  workspaceId: string;
  now: Date;
  projects: ProjectRecord[];
  issues: IssueRecord[];
  comments: CommentRecord[];
  links: IssueLinkRecord[];
  documents: DocumentRecord[];
  activity: ActivityRecord[];
  /** Keys of issues that exist but the current user cannot see. Never exposed in output. */
  restrictedIssueKeys: string[];
  /** Keyed by record id (issue, comment, link, document, activity). */
  access: Readonly<Record<string, RecordAccess>>;
}
