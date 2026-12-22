// SYNTHETIC DATA. This module holds a fictional organization. It is not connected to any Atlassian site.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  CommentRecord,
  DocumentRecord,
  IssueLinkRecord,
  IssueRecord,
  ProjectRecord,
  RecordAccess,
  SourceSnapshot,
} from "@ghostline/core";
import type { ExactOperation, IssueState, JiraWriter, SourceReader, SourceScope } from "@ghostline/actions";
import { WriteRejectedError } from "@ghostline/actions";

export interface SyntheticState {
  seededAt: string;
  projects: ProjectRecord[];
  issues: IssueRecord[];
  comments: CommentRecord[];
  links: IssueLinkRecord[];
  documents: DocumentRecord[];
  writes: { ref: string; operation: string; issueKey: string; at: string; marker: string }[];
}

const DAY = 86_400_000;

/** The synthetic organization: four projects, cross-project chains, incomplete reviews, knowledge concentration and silent risks. */
export function buildDataset(seededAt: Date): SyntheticState {
  const updated = new Date(seededAt.getTime() - 2 * DAY);
  const issue = (over: Partial<IssueRecord> & Pick<IssueRecord, "id" | "key" | "projectId" | "summary">): IssueRecord => ({
    issueType: "Task",
    status: "In Progress",
    statusCategory: "IN_PROGRESS",
    priority: "MEDIUM",
    labels: [],
    updatedAt: updated,
    sourceUrl: `https://synthetic.example/browse/${over.key}`,
    ...over,
  });
  return {
    seededAt: seededAt.toISOString(),
    projects: [
      { id: "p-rel", key: "REL", name: "Release Management (synthetic)" },
      { id: "p-sec", key: "SEC", name: "Security (synthetic)" },
      { id: "p-ops", key: "OPS", name: "Operations (synthetic)" },
      { id: "p-pay", key: "PAY", name: "Payments (synthetic)" },
    ],
    issues: [
      issue({
        id: "r1",
        key: "REL-1",
        projectId: "p-rel",
        issueType: "Release",
        priority: "HIGHEST",
        summary: "Checkout release 4.2",
        status: "Ready for Release",
        statusCategory: "IN_PROGRESS",
      }),
      issue({
        id: "s1",
        key: "SEC-7",
        projectId: "p-sec",
        parentId: "r1",
        labels: ["security-review"],
        priority: "HIGH",
        summary: "Security review for checkout 4.2",
        status: "In Review",
        statusCategory: "IN_PROGRESS",
      }),
      issue({
        id: "o1",
        key: "OPS-8",
        projectId: "p-ops",
        priority: "HIGH",
        summary: "Provision staging database replica",
        assigneeId: "acc-ops-lead",
      }),
      issue({
        id: "p1",
        key: "PAY-3",
        projectId: "p-pay",
        priority: "HIGH",
        summary: "Vendor payment gateway certificate rotation",
        assigneeId: "acc-pay-lead",
      }),
      issue({
        id: "p2",
        key: "PAY-4",
        projectId: "p-pay",
        priority: "MEDIUM",
        summary: "Webhook retry handling",
        description: "Temporary fix: retry disabled for the settlement webhook. Depends on OPS-999 for the new queue.",
      }),
      issue({
        id: "p3",
        key: "PAY-5",
        projectId: "p-pay",
        priority: "MEDIUM",
        summary: "Sandbox settlement tests",
        description: "Still unresolved: vendor delay on the sandbox certificate.",
      }),
      issue({ id: "p4", key: "PAY-6", projectId: "p-pay", priority: "MEDIUM", summary: "Token storage review" }),
      issue({ id: "p5", key: "PAY-9", projectId: "p-pay", priority: "HIGHEST", summary: "Refund idempotency keys", assigneeId: null }),
      issue({ id: "a1", key: "PAY-11", projectId: "p-pay", components: ["auth"], summary: "Session token rotation" }),
      issue({ id: "a2", key: "PAY-12", projectId: "p-pay", components: ["auth"], summary: "Login rate limiting" }),
      issue({ id: "o20", key: "OPS-20", projectId: "p-ops", summary: "Cutover plan sign-off", status: "Done", statusCategory: "DONE" }),
      issue({ id: "o30", key: "OPS-30", projectId: "p-ops", summary: "Cutover parent task", status: "Done", statusCategory: "DONE" }),
      issue({ id: "o31", key: "OPS-31", projectId: "p-ops", parentId: "o30", summary: "Verify rollback script" }),
    ],
    comments: [
      {
        id: "c-sec",
        issueId: "p4",
        body: "Security concern: session tokens are written to the debug log.",
        authorId: "acc-sec",
        updatedAt: updated,
        sourceUrl: "https://synthetic.example/browse/PAY-6",
      },
      ...["acc-priya", "acc-priya", "acc-priya", "acc-priya", "acc-priya", "acc-priya"].map((author, i) => ({
        id: `c-auth-${i}`,
        issueId: i < 3 ? "a1" : "a2",
        body: "Working on the token flow, see the attached notes.",
        authorId: author,
        updatedAt: updated,
      })),
    ],
    links: [
      // OPS-8 blocks REL-1 (cross-project). PAY-3 blocks OPS-8 (cross-project). Chain: REL-1 <- OPS-8 <- PAY-3.
      { id: "l-ops-rel", linkType: "BLOCKS", sourceIssueId: "o1", targetIssueId: "r1", updatedAt: updated },
      { id: "l-pay-ops", linkType: "BLOCKS", sourceIssueId: "p1", targetIssueId: "o1", updatedAt: updated },
    ],
    documents: [
      {
        id: "d1",
        title: "Cutover runbook (synthetic)",
        status: "Not approved",
        labels: ["required-doc"],
        linkedIssueIds: ["o20"],
        updatedAt: updated,
      },
    ],
    writes: [],
  };
}

const PROJECT_OF = (state: SyntheticState, issueId: string): string | undefined => state.issues.find((i) => i.id === issueId)?.projectId;

export class SyntheticSource implements SourceReader, JiraWriter {
  private constructor(
    private readonly file: string | undefined,
    public state: SyntheticState,
  ) {}

  /** Loads persisted synthetic state, or creates the dataset when none exists. */
  static open(file: string | undefined, now: Date): SyntheticSource {
    if (file && existsSync(file)) return new SyntheticSource(file, JSON.parse(readFileSync(file, "utf8")) as SyntheticState);
    return new SyntheticSource(file, buildDataset(now));
  }

  reset(now: Date): void {
    this.state = buildDataset(now);
    this.save();
  }

  save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.state, null, 2));
  }

  /** Demo-only: simulates a change made in the source system, such as a review being completed. */
  mutateIssue(key: string, patch: { status?: string; statusCategory?: IssueRecord["statusCategory"] }, now: Date): boolean {
    const issue = this.state.issues.find((i) => i.key === key);
    if (!issue) return false;
    Object.assign(issue, patch, { updatedAt: new Date(now.getTime() - 0) });
    this.save();
    return true;
  }

  private access(): Record<string, RecordAccess> {
    const acc: Record<string, RecordAccess> = {};
    const ok: RecordAccess = { workspaceId: "ws-demo", verifiable: true, accessible: true };
    for (const r of [...this.state.issues, ...this.state.comments, ...this.state.links, ...this.state.documents]) acc[r.id] = ok;
    return acc;
  }

  snapshot(now: Date): SourceSnapshot {
    return {
      workspaceId: "ws-demo",
      now,
      projects: this.state.projects,
      issues: this.state.issues,
      comments: this.state.comments,
      links: this.state.links,
      documents: this.state.documents,
      activity: [],
      restrictedIssueKeys: [],
      access: this.access(),
    };
  }

  private issueOrNull(id: string): IssueRecord | undefined {
    return this.state.issues.find((i) => i.id === id);
  }

  async readIssue(scope: SourceScope, issueId: string): Promise<IssueState | null> {
    if (scope.workspaceId !== "ws-demo") return null;
    const i = this.issueOrNull(issueId);
    if (!i) return null;
    const project = this.state.projects.find((p) => p.id === i.projectId);
    return { id: i.id, key: i.key, projectKey: project?.key ?? "", status: i.status, statusCategory: i.statusCategory };
  }

  async readRecordUpdatedAt(scope: SourceScope, recordId: string): Promise<Date | null> {
    if (scope.workspaceId !== "ws-demo") return null;
    const rec =
      this.issueOrNull(recordId) ??
      this.state.comments.find((c) => c.id === recordId) ??
      this.state.links.find((l) => l.id === recordId) ??
      this.state.documents.find((d) => d.id === recordId);
    return rec ? rec.updatedAt : null;
  }

  async apply(op: ExactOperation): Promise<{ ref: string }> {
    const now = new Date();
    if (op.operation === "ADD_EVIDENCE_COMMENT") {
      const id = `c-gl-${this.state.comments.length + 1}`;
      this.state.comments.push({ id, issueId: op.issueId, body: op.change.body, authorId: "demo-ghostline-bot", updatedAt: now });
      const ref = `synthetic-comment:${id}`;
      this.state.writes.push({ ref, operation: op.operation, issueKey: op.issueKey, at: now.toISOString(), marker: op.idempotencyMarker });
      this.save();
      return { ref };
    }
    const blockerId = op.change.blockerIssueId;
    const exists = this.state.links.find((l) => l.linkType === "BLOCKS" && l.sourceIssueId === blockerId && l.targetIssueId === op.issueId);
    if (exists) return { ref: `synthetic-link:${exists.id}` };
    if (this.state.links.some((l) => l.linkType === "BLOCKS" && l.sourceIssueId === op.issueId && l.targetIssueId === blockerId)) {
      throw new WriteRejectedError("the target already blocks this issue; a reverse link would form a cycle");
    }
    const id = `l-gl-${this.state.links.length + 1}`;
    this.state.links.push({ id, linkType: "BLOCKS", sourceIssueId: blockerId, targetIssueId: op.issueId, updatedAt: now });
    const ref = `synthetic-link:${id}`;
    this.state.writes.push({ ref, operation: op.operation, issueKey: op.issueKey, at: now.toISOString(), marker: op.idempotencyMarker });
    this.save();
    return { ref };
  }

  async findApplied(op: ExactOperation): Promise<{ ref: string } | null> {
    const hit = this.state.writes.find((w) => w.marker === op.idempotencyMarker && w.issueKey === op.issueKey);
    return hit ? { ref: hit.ref } : null;
  }

  projectOf(issueId: string): string | undefined {
    return PROJECT_OF(this.state, issueId);
  }
}
