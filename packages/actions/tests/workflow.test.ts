import { describe, it, expect, afterEach } from "vitest";
import { SqlRepository, SqliteClient, type Scope } from "@ghostline/storage";
import type { Evidence, Finding, FindingStatus } from "@ghostline/core";
import { ActionService, ActionError, MembershipPolicy, type ProposeInput } from "../src/index.js";
import { FakeJira, type FakeRecord } from "./fakes.js";
import { mkdtempSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const T0 = new Date("2026-12-10T09:00:00.000Z"); // source last-updated time
const T1 = new Date("2026-12-21T10:00:00.000Z"); // now
const A: Scope = { workspaceId: "ws-a" };
const B: Scope = { workspaceId: "ws-b" };
const FID = "RG-001:r1|s1|i1";
const TTL_MS = 72 * 3600 * 1000;

const members = {
  "ws-a": {
    alice: ["proposer"] as const,
    bob: ["approver"] as const,
    carol: ["viewer"] as const,
    dave: ["executor"] as const,
    pat: ["proposer", "approver"] as const,
  },
  "ws-b": { eve: ["approver", "executor"] as const },
};

const issueRecord = (id: string, key: string, projectKey: string, over: Partial<FakeRecord> = {}): FakeRecord => ({
  id,
  key,
  projectKey,
  workspaceId: "ws-a",
  status: "In Progress",
  statusCategory: "IN_PROGRESS",
  updatedAt: T0,
  accessible: true,
  isIssue: true,
  ...over,
});

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});

interface Harness {
  repo: SqlRepository;
  jira: FakeJira;
  service: ActionService;
  now: { value: Date };
  path: string;
  reopen(): Promise<Harness>;
}

async function harness(path?: string, jira = new FakeJira(), now = { value: T1 }): Promise<Harness> {
  const dbPath = path ?? join(mkdtempSync(join(tmpdir(), "gl-act-")), "gl.sqlite");
  const client = new SqliteClient(dbPath);
  open.push(client);
  const repo = new SqlRepository(client);
  await repo.migrate();
  await repo.ensureWorkspace({ id: "ws-a", name: "A", platform: "jira", installationId: "inst-a", createdAt: T0 });
  await repo.ensureWorkspace({ id: "ws-b", name: "B", platform: "jira", installationId: "inst-b", createdAt: T0 });
  // Random ids, as in production. A counter would restart after a restart and collide with stored ids.
  const service = new ActionService({
    repo,
    reader: jira,
    writer: jira,
    policy: new MembershipPolicy(members as never, { requireSeparation: true }),
    clock: () => now.value,
    newId: () => randomUUID(),
  });
  return {
    repo,
    jira,
    service,
    now,
    path: dbPath,
    reopen: async () => harness(dbPath, jira, now),
  };
}

/** Standard fixture: REL-1 (ready release), SEC-7 (open review), OPS-8 (unfinished infra). Finding cites all three. */
async function seedWorld(h: Harness, status: FindingStatus = "INVESTIGATING"): Promise<void> {
  h.jira.add(issueRecord("r1", "REL-1", "REL", { status: "Ready for Release" }));
  h.jira.add(issueRecord("s1", "SEC-7", "SEC"));
  h.jira.add(issueRecord("i1", "OPS-8", "OPS"));
  const finding: Finding = {
    id: FID,
    workspaceId: "ws-a",
    detectorType: "REALITY_GAP",
    ruleId: "RG-001",
    ruleVersion: 1,
    severity: "HIGH",
    status: "OPEN",
    summary: "Release REL-1 is ready while SEC-7 is open",
    explanation: "Synthetic fixture",
    confidence: "HIGH",
    createdAt: T0,
    updatedAt: T0,
    lastVerifiedAt: T0,
  };
  const ev = (sourceId: string): Evidence => ({
    id: `${FID}#${sourceId}`,
    findingId: FID,
    sourceType: "JIRA_ISSUE",
    sourceId,
    sourceUrl: `https://example.atlassian.net/browse/${sourceId}`,
    excerpt: `${sourceId} label`,
    sourceUpdatedAt: T0,
    capturedAt: T0,
  });
  await h.repo.upsertFinding(A, finding, [ev("r1"), ev("s1"), ev("i1")]);
  if (status !== "OPEN") {
    // Walk the state machine to the requested status (OPEN -> INVESTIGATING is the only path used here).
    if (status === "INVESTIGATING") await h.repo.updateFindingStatus(A, FID, "INVESTIGATING", T0);
    else if (status === "NEEDS_RECHECK") await h.repo.updateFindingStatus(A, FID, "NEEDS_RECHECK", T0);
    else if (status === "DISMISSED") await h.repo.updateFindingStatus(A, FID, "DISMISSED", T0);
    else if (status === "CONFIRMED") await h.repo.updateFindingStatus(A, FID, "CONFIRMED", T0);
  }
}

const commentInput = (): ProposeInput => ({
  findingId: FID,
  operation: "ADD_EVIDENCE_COMMENT",
  target: { issueId: "i1", issueKey: "OPS-8", projectKey: "OPS" },
});
const blockerInput = (): ProposeInput => ({
  findingId: FID,
  operation: "PROPOSE_BLOCKER",
  target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" },
  blocker: { issueId: "i1", issueKey: "OPS-8" },
});

async function proposeAndApprove(h: Harness, input = commentInput()) {
  const { action } = await h.service.propose(A, { id: "alice" }, input);
  const approved = await h.service.approve(A, { id: "bob" }, action.id);
  return approved;
}

async function expectCode(p: Promise<unknown>, code: string): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ActionError);
  expect((err as ActionError).code).toBe(code);
}

describe("1. proposals", () => {
  it("records target, exact change, finding and evidence references, creation time and expiry", async () => {
    const h = await harness();
    await seedWorld(h);
    const { action, created } = await h.service.propose(A, { id: "alice" }, commentInput());
    expect(created).toBe(true);
    expect(action.approvalStatus).toBe("PENDING");
    expect(action.targetId).toBe("i1");
    expect(action.payload["operation"]).toBe("ADD_EVIDENCE_COMMENT");
    expect(action.payload["issueKey"]).toBe("OPS-8");
    expect(action.payload["findingId"]).toBe(FID);
    expect(action.payload["evidenceIds"]).toEqual([`${FID}#i1`, `${FID}#r1`, `${FID}#s1`]);
    expect(action.payload["createdAt"]).toBe(T1.toISOString());
    expect(action.payload["expiresAt"]).toBe(new Date(T1.getTime() + TTL_MS).toISOString());
    const change = action.payload["change"] as { body: string };
    expect(change.body).toContain("SEC-7");
    expect(change.body).toContain(action.payload["marker"] as string);
    const audit = await h.repo.listAudit(A);
    expect(audit.map((e) => e.actionType)).toContain("PROPOSAL_CREATED");
  });

  it("rejects a proposal from a stale finding (NEEDS_RECHECK)", async () => {
    const h = await harness();
    await seedWorld(h, "NEEDS_RECHECK");
    await expectCode(h.service.propose(A, { id: "alice" }, commentInput()), "FINDING_NOT_ACTIVE");
    expect(await h.repo.listActions(A)).toEqual([]);
    expect((await h.repo.listAudit(A)).map((e) => e.actionType)).toContain("PROPOSAL_REJECTED");
  });

  it("rejects a proposal from a dismissed finding", async () => {
    const h = await harness();
    await seedWorld(h, "DISMISSED");
    await expectCode(h.service.propose(A, { id: "alice" }, commentInput()), "FINDING_NOT_ACTIVE");
  });

  it("rejects a proposal from a resolved finding", async () => {
    const h = await harness();
    await seedWorld(h, "INVESTIGATING");
    await h.repo.updateFindingStatus(A, FID, "RESOLVED", T1);
    await expectCode(h.service.propose(A, { id: "alice" }, commentInput()), "FINDING_NOT_ACTIVE");
  });

  it("rejects a target that the finding's evidence does not cite", async () => {
    const h = await harness();
    await seedWorld(h);
    const input = { ...commentInput(), target: { issueId: "ghost", issueKey: "OPS-99", projectKey: "OPS" } };
    await expectCode(h.service.propose(A, { id: "alice" }, input), "NOT_ELIGIBLE");
  });

  it("a viewer cannot propose", async () => {
    const h = await harness();
    await seedWorld(h);
    await expectCode(h.service.propose(A, { id: "carol" }, commentInput()), "FORBIDDEN");
    expect(await h.repo.listActions(A)).toEqual([]);
  });

  it("proposing the same operation twice returns the existing action", async () => {
    const h = await harness();
    await seedWorld(h);
    const first = await h.service.propose(A, { id: "alice" }, commentInput());
    const second = await h.service.propose(A, { id: "alice" }, commentInput());
    expect(second.created).toBe(false);
    expect(second.action.id).toBe(first.action.id);
    expect(await h.repo.listActions(A)).toHaveLength(1);
  });
});

describe("2. approval and rejection", () => {
  it("refuses an unauthenticated approval with zero Jira writes", async () => {
    const h = await harness();
    await seedWorld(h);
    const { action } = await h.service.propose(A, { id: "alice" }, commentInput());
    await expectCode(h.service.approve(A, undefined, action.id), "UNAUTHENTICATED");
    await expectCode(h.service.approve(A, { id: "  " }, action.id), "UNAUTHENTICATED");
    expect(h.jira.applyCalls).toBe(0);
    expect(h.jira.writes).toHaveLength(0);
  });

  it("refuses approval by an unauthorized workspace member with zero Jira writes", async () => {
    const h = await harness();
    await seedWorld(h);
    const { action } = await h.service.propose(A, { id: "alice" }, commentInput());
    await expectCode(h.service.approve(A, { id: "carol" }, action.id), "FORBIDDEN");
    await expectCode(h.service.approve(A, { id: "mallory" }, action.id), "FORBIDDEN");
    expect(h.jira.writes).toHaveLength(0);
    const denied = (await h.repo.listAudit(A)).filter((e) => e.actionType === "APPROVAL_DENIED");
    expect(denied).toHaveLength(2);
    expect(denied.every((e) => e.outcome === "DENIED")).toBe(true);
  });

  it("refuses self-approval by the proposer", async () => {
    const h = await harness();
    await seedWorld(h);
    const { action } = await h.service.propose(A, { id: "pat" }, commentInput());
    await expectCode(h.service.approve(A, { id: "pat" }, action.id), "FORBIDDEN");
    expect(h.jira.writes).toHaveLength(0);
  });

  it("a rejected proposal results in zero Jira writes, even when execution is attempted", async () => {
    const h = await harness();
    await seedWorld(h);
    const { action } = await h.service.propose(A, { id: "alice" }, commentInput());
    const rejected = await h.service.reject(A, { id: "bob" }, action.id, "not needed");
    expect(rejected.approvalStatus).toBe("REJECTED");
    await expectCode(h.service.execute(A, { id: "dave" }, action.id), "INVALID_STATE");
    await expectCode(h.service.approve(A, { id: "bob" }, action.id), "INVALID_STATE");
    expect(h.jira.applyCalls).toBe(0);
    expect(h.jira.writes).toHaveLength(0);
    expect((await h.repo.listAudit(A)).map((e) => e.actionType)).toContain("REJECTED");
  });

  it("an unauthorized rejection is denied and audited", async () => {
    const h = await harness();
    await seedWorld(h);
    const { action } = await h.service.propose(A, { id: "alice" }, commentInput());
    await expectCode(h.service.reject(A, { id: "carol" }, action.id, "x"), "FORBIDDEN");
    expect((await h.repo.getAction(A, action.id))?.approvalStatus).toBe("PENDING");
  });

  it("a duplicate approval creates no second action and no second write", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    await expectCode(h.service.approve(A, { id: "bob" }, approved.id), "DUPLICATE");
    expect((await h.repo.getAction(A, approved.id))?.approvalStatus).toBe("APPROVED");
    expect((await h.repo.listAudit(A)).map((e) => e.actionType)).toContain("APPROVAL_DUPLICATE");
    await h.service.execute(A, { id: "dave" }, approved.id);
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "DUPLICATE");
    expect(h.jira.writes).toHaveLength(1);
  });

  it("an expired proposal cannot be approved", async () => {
    const now = { value: T1 };
    const h = await harness(undefined, new FakeJira(), now);
    await seedWorld(h);
    const { action } = await h.service.propose(A, { id: "alice" }, commentInput());
    now.value = new Date(T1.getTime() + TTL_MS + 1000);
    await expectCode(h.service.approve(A, { id: "bob" }, action.id), "EXPIRED");
    expect(h.jira.writes).toHaveLength(0);
  });
});

describe("3. execution", () => {
  it("a successful approval performs exactly the intended write and records it", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    const done = await h.service.execute(A, { id: "dave" }, approved.id);

    expect(h.jira.writes).toHaveLength(1);
    const write = h.jira.writes[0]!;
    expect(write.operation).toBe("ADD_EVIDENCE_COMMENT");
    expect(write.issueKey).toBe("OPS-8");
    expect(write.workspaceId).toBe("ws-a");
    expect(write.change).toEqual({ body: approved.payload["change"] && (approved.payload["change"] as { body: string }).body });
    expect(done.approvalStatus).toBe("EXECUTED");
    expect(done.executionResult).toMatch(/^ref:/);
    expect(done.executedAt?.toISOString()).toBe(T1.toISOString());

    const types = (await h.repo.listAudit(A)).map((e) => e.actionType);
    for (const t of ["PROPOSAL_CREATED", "APPROVED", "EXECUTION_ATTEMPTED", "EXECUTION_SUCCESS"]) expect(types).toContain(t);
  });

  it("a blocker proposal writes exactly one Blocks link from the blocker to the target", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h, blockerInput());
    await h.service.execute(A, { id: "dave" }, approved.id);
    expect(h.jira.writes).toHaveLength(1);
    const write = h.jira.writes[0]!;
    expect(write.operation).toBe("PROPOSE_BLOCKER");
    expect(write.issueKey).toBe("REL-1");
    expect(write.change).toMatchObject({ blockerIssueKey: "OPS-8", linkType: "Blocks" });
  });

  it("stale evidence blocks execution with zero writes", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    h.jira.records.get("s1")!.updatedAt = T1; // SEC-7 changed after the proposal was created
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "STALE_EVIDENCE");
    expect(h.jira.applyCalls).toBe(0);
    expect((await h.repo.getAction(A, approved.id))?.approvalStatus).toBe("FAILED");
    expect((await h.repo.listAudit(A)).map((e) => e.actionType)).toContain("EXECUTION_BLOCKED");
  });

  it("evidence that becomes inaccessible blocks execution with zero writes", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    h.jira.records.get("s1")!.accessible = false;
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "STALE_EVIDENCE");
    expect(h.jira.applyCalls).toBe(0);
  });

  it("a resolved finding blocks execution with zero writes", async () => {
    const h = await harness();
    await seedWorld(h, "INVESTIGATING");
    const approved = await proposeAndApprove(h);
    await h.repo.updateFindingStatus(A, FID, "RESOLVED", T1);
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "FINDING_NOT_ACTIVE");
    expect(h.jira.applyCalls).toBe(0);
  });

  it("an inaccessible target issue blocks execution with zero writes", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    h.jira.records.get("i1")!.accessible = false;
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "TARGET_UNAVAILABLE");
    expect(h.jira.applyCalls).toBe(0);
  });

  it("a blocker that is already Done blocks a blocker link with zero writes", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h, blockerInput());
    h.jira.records.get("i1")!.statusCategory = "DONE";
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "TARGET_UNAVAILABLE");
    expect(h.jira.applyCalls).toBe(0);
  });

  it("a user without the executor role cannot execute, with zero writes", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    await expectCode(h.service.execute(A, { id: "bob" }, approved.id), "FORBIDDEN");
    expect(h.jira.applyCalls).toBe(0);
  });

  it("concurrent executions produce exactly one write", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    const results = await Promise.allSettled([
      h.service.execute(A, { id: "dave" }, approved.id),
      h.service.execute(A, { id: "dave" }, approved.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(h.jira.applyCalls).toBe(1);
    expect(h.jira.writes).toHaveLength(1);
  });

  it("a definite rejection by the source is recorded as FAILED with an audit entry", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    h.jira.mode = "reject";
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "WRITE_FAILED");
    expect((await h.repo.getAction(A, approved.id))?.approvalStatus).toBe("FAILED");
    expect(h.jira.writes).toHaveLength(0);
    const failed = (await h.repo.listAudit(A)).find((e) => e.actionType === "EXECUTION_FAILED");
    expect(failed?.outcome).toBe("FAILURE");
  });

  it("a timeout where nothing was applied is UNKNOWN, is never retried automatically, and reconciles to FAILED", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    h.jira.mode = "timeout";
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "OUTCOME_UNKNOWN");
    expect(h.jira.applyCalls).toBe(1);
    // No automatic retry: a second execute is refused without touching Jira.
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "INVALID_STATE");
    expect(h.jira.applyCalls).toBe(1);

    const reconciled = await h.service.reconcile(A, { id: "dave" }, approved.id);
    expect(reconciled.approvalStatus).toBe("FAILED");
    expect(h.jira.writes).toHaveLength(0);
    expect((await h.repo.listAudit(A)).map((e) => e.actionType)).toContain("RECONCILED_NOT_APPLIED");
  });

  it("a timeout after the write was applied reconciles to EXECUTED, never to a second write", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    h.jira.mode = "applied-then-timeout";
    await expectCode(h.service.execute(A, { id: "dave" }, approved.id), "OUTCOME_UNKNOWN");
    expect(h.jira.writes).toHaveLength(1);

    const reconciled = await h.service.reconcile(A, { id: "dave" }, approved.id);
    expect(reconciled.approvalStatus).toBe("EXECUTED");
    expect(reconciled.executionResult).toMatch(/reconciled ref:/);
    expect(h.jira.writes).toHaveLength(1);
    await expectCode(h.service.reconcile(A, { id: "dave" }, approved.id), "INVALID_STATE");
    expect(h.jira.writes).toHaveLength(1);
  });
});

describe("4. audit", () => {
  it("records proposal, approval, rejection, attempt, success and failure with actor, timestamp, operation and target", async () => {
    const h = await harness();
    await seedWorld(h);
    const first = await proposeAndApprove(h);
    await h.service.execute(A, { id: "dave" }, first.id);
    const second = await h.service.propose(A, { id: "alice" }, blockerInput());
    await h.service.reject(A, { id: "bob" }, second.action.id, "out of scope");
    const log = await h.repo.listAudit(A);
    const types = log.map((e) => e.actionType);
    for (const t of ["PROPOSAL_CREATED", "APPROVED", "EXECUTION_ATTEMPTED", "EXECUTION_SUCCESS", "PROPOSAL_CREATED", "REJECTED"]) {
      expect(types).toContain(t);
    }
    for (const e of log) {
      expect(e.actorId).toBeTruthy();
      expect(e.timestamp).toBeInstanceOf(Date);
      expect(e.targetId).toBeTruthy();
      expect(e.workspaceId).toBe("ws-a");
    }
    const executed = log.find((e) => e.actionType === "EXECUTION_SUCCESS");
    expect(executed?.actorId).toBe("dave");
    expect(executed?.metadata["issueKey"]).toBe("OPS-8");
  });

  it("audit history survives an application restart", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    await h.service.execute(A, { id: "dave" }, approved.id);
    const before = await h.repo.listAudit(A);
    await h.repo.close();
    open.length = 0;

    const restarted = await h.reopen();
    const after = await restarted.repo.listAudit(A);
    expect(after).toEqual(before);
    expect(after.length).toBeGreaterThan(0);
  });
});

describe("5. workspace isolation", () => {
  it("a user from another workspace cannot approve, execute or see an action", async () => {
    const h = await harness();
    await seedWorld(h);
    const { action } = await h.service.propose(A, { id: "alice" }, commentInput());
    await expectCode(h.service.approve(B, { id: "eve" }, action.id), "NOT_FOUND");
    await expectCode(h.service.execute(B, { id: "eve" }, action.id), "NOT_FOUND");
    expect(await h.service.getProposal(B, action.id)).toBeNull();
    expect(h.jira.writes).toHaveLength(0);
  });

  it("an approved action cannot be executed through another workspace's scope", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    await expectCode(h.service.execute(B, { id: "eve" }, approved.id), "NOT_FOUND");
    expect(h.jira.applyCalls).toBe(0);
    expect((await h.repo.getAction(A, approved.id))?.approvalStatus).toBe("APPROVED");
  });
});

describe("6. restart between approval and execution", () => {
  it("an approved action executes after the application restarts, with a single write", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    await h.repo.close();
    open.length = 0;

    const restarted = await h.reopen();
    const done = await restarted.service.execute(A, { id: "dave" }, approved.id);
    expect(done.approvalStatus).toBe("EXECUTED");
    expect(h.jira.writes).toHaveLength(1);
  });
});

describe("7. crash recovery", () => {
  it("an action interrupted mid-execution is marked UNKNOWN on recovery, never re-executed", async () => {
    const h = await harness();
    await seedWorld(h);
    const approved = await proposeAndApprove(h);
    // Simulate a crash after the EXECUTING claim and before the outcome was written.
    await h.repo.transitionAction(A, approved.id, "APPROVED", "EXECUTING");
    await h.repo.close();
    open.length = 0;

    const restarted = await h.reopen();
    const recovered = await restarted.service.recoverInterrupted(A);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.approvalStatus).toBe("UNKNOWN");
    expect(h.jira.applyCalls).toBe(0);
    await expectCode(restarted.service.execute(A, { id: "dave" }, approved.id), "INVALID_STATE");
    expect(h.jira.applyCalls).toBe(0);
    const reconciled = await restarted.service.reconcile(A, { id: "dave" }, approved.id);
    expect(reconciled.approvalStatus).toBe("FAILED");
    expect((await restarted.repo.listAudit(A)).map((e) => e.actionType)).toContain("EXECUTION_INTERRUPTED");
  });

  it("recovery with nothing interrupted changes nothing", async () => {
    const h = await harness();
    await seedWorld(h);
    await proposeAndApprove(h);
    expect(await h.service.recoverInterrupted(A)).toEqual([]);
  });
});
