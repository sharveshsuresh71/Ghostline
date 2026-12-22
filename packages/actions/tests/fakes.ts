// In-memory Jira stand-in for tests only. It implements the same connector interfaces the real connector will.
import {
  WriteRejectedError,
  WriteTimeoutError,
  type ExactOperation,
  type IssueState,
  type JiraWriter,
  type SourceReader,
  type SourceScope,
} from "../src/index.js";

export type WriteMode =
  | "ok" // applied, response received
  | "reject" // source definitely rejected; nothing applied
  | "timeout" // request lost before reaching Jira; nothing applied
  | "applied-then-timeout"; // applied, but the response was lost

export interface FakeRecord {
  id: string;
  key: string;
  projectKey: string;
  workspaceId: string;
  status: string;
  statusCategory: "TODO" | "IN_PROGRESS" | "DONE";
  updatedAt: Date;
  accessible: boolean;
  isIssue: boolean;
}

export class FakeJira implements SourceReader, JiraWriter {
  readonly records = new Map<string, FakeRecord>();
  /** Operations that were actually applied to the fake Jira. This is the write log. */
  readonly writes: ExactOperation[] = [];
  readonly refs = new Map<ExactOperation, string>();
  applyCalls = 0;
  lookupCalls = 0;
  mode: WriteMode = "ok";
  private seq = 0;

  add(record: FakeRecord): void {
    this.records.set(record.id, record);
  }

  async readIssue(scope: SourceScope, issueId: string): Promise<IssueState | null> {
    const r = this.records.get(issueId);
    if (!r || !r.isIssue || !r.accessible || r.workspaceId !== scope.workspaceId) return null;
    return { id: r.id, key: r.key, projectKey: r.projectKey, status: r.status, statusCategory: r.statusCategory };
  }

  async readRecordUpdatedAt(scope: SourceScope, recordId: string): Promise<Date | null> {
    const r = this.records.get(recordId);
    if (!r || !r.accessible || r.workspaceId !== scope.workspaceId) return null;
    return r.updatedAt;
  }

  async apply(op: ExactOperation): Promise<{ ref: string }> {
    this.applyCalls++;
    const target = this.records.get(op.issueId);
    if (!target || target.workspaceId !== op.workspaceId) throw new WriteRejectedError("unknown issue");
    if (this.mode === "reject") throw new WriteRejectedError("400 Bad Request: field rejected");
    if (this.mode === "timeout") throw new WriteTimeoutError("504 gateway timeout before apply");
    const ref = `ref-${++this.seq}`;
    this.writes.push(op);
    this.refs.set(op, ref);
    if (this.mode === "applied-then-timeout") throw new WriteTimeoutError("504 gateway timeout after apply");
    return { ref };
  }

  async findApplied(op: ExactOperation): Promise<{ ref: string } | null> {
    this.lookupCalls++;
    const hit = this.writes.find(
      (w) => w.idempotencyMarker === op.idempotencyMarker && w.issueId === op.issueId && w.operation === op.operation,
    );
    return hit ? { ref: this.refs.get(hit) ?? "unknown" } : null;
  }
}
