/**
 * Boundary between the action service and the source system (Jira). The service never calls
 * Jira directly. Milestone C supplies the real implementation. Tests use an in-memory fake.
 */

export interface SourceScope {
  readonly workspaceId: string;
}

/** Current state of a source issue, as the connector can see it for the acting user. */
export interface IssueState {
  id: string;
  key: string;
  projectKey: string;
  status: string;
  statusCategory: "TODO" | "IN_PROGRESS" | "DONE";
}

/** The exact write that will be sent. Built only from an approved proposal payload. */
export type ExactOperation =
  | {
      operation: "ADD_EVIDENCE_COMMENT";
      workspaceId: string;
      issueId: string;
      issueKey: string;
      projectKey: string;
      idempotencyMarker: string;
      change: { body: string };
    }
  | {
      operation: "PROPOSE_BLOCKER";
      workspaceId: string;
      issueId: string;
      issueKey: string;
      projectKey: string;
      idempotencyMarker: string;
      change: { blockerIssueId: string; blockerIssueKey: string; linkType: "Blocks"; marker: string };
    };

/** Raised only when the source definitely rejected the request and nothing was written. */
export class WriteRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WriteRejectedError";
  }
}

/** Raised when the outcome of a write request is unknown (timeout, dropped connection, 5xx). */
export class WriteTimeoutError extends Error {
  constructor(message = "write outcome unknown") {
    super(message);
    this.name = "WriteTimeoutError";
  }
}

export interface SourceReader {
  /** Returns null when the issue is missing OR not accessible to the acting user. Never discloses which. */
  readIssue(scope: SourceScope, issueId: string): Promise<IssueState | null>;
  /** Returns the current updatedAt of any source record, or null when missing or inaccessible. */
  readRecordUpdatedAt(scope: SourceScope, recordId: string): Promise<Date | null>;
}

export interface JiraWriter {
  apply(op: ExactOperation): Promise<{ ref: string }>;
  /** Looks for evidence that a previous request for this operation succeeded. Used before any retry decision. */
  findApplied(op: ExactOperation): Promise<{ ref: string } | null>;
}
