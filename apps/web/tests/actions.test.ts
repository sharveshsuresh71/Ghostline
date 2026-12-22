import { describe, it, expect } from "vitest";
import { affordances, explainResult, filterAudit, groupByStatus } from "../src/lib/actions";

describe("approval controls shown to each viewer", () => {
  it("a pending action can be approved by an approver who did not propose it", () => {
    expect(affordances("PENDING", ["approver"], "demo-bob", "demo-alice")).toMatchObject({ canApprove: true, canReject: true });
  });
  it("a viewer sees no approve or reject controls", () => {
    const a = affordances("PENDING", ["viewer"], "demo-carol", "demo-alice");
    expect(a.canApprove).toBe(false);
    expect(a.canReject).toBe(false);
    expect(a.reason).toMatch(/cannot approve/);
  });
  it("a proposer cannot approve their own action, but may still reject it", () => {
    const a = affordances("PENDING", ["proposer", "approver"], "demo-pat", "demo-pat");
    expect(a.canApprove).toBe(false);
    expect(a.canReject).toBe(true);
  });
  it("only an executor sees the execute control on an approved action", () => {
    expect(affordances("APPROVED", ["executor"], "demo-dave", "demo-alice").canExecute).toBe(true);
    expect(affordances("APPROVED", ["approver"], "demo-bob", "demo-alice").canExecute).toBe(false);
  });
  it("an unknown-outcome action shows no write control", () => {
    const a = affordances("UNKNOWN", ["executor", "approver"], "demo-dave", "demo-alice");
    expect(a.canExecute).toBe(false);
    expect(a.reason).toMatch(/Reconcile/);
  });
  it("completed, failed and rejected actions show no controls", () => {
    for (const s of ["EXECUTED", "FAILED", "REJECTED", "EXECUTING"]) {
      const a = affordances(s, ["approver", "executor"], "demo-bob", "demo-alice");
      expect(a.canApprove || a.canReject || a.canExecute).toBe(false);
    }
  });
});

describe("result explanations", () => {
  it("explains a blocked execution without implying a write happened", () => {
    expect(explainResult("FAILED", "blocked: Finding is RESOLVED")).toMatch(/before any write/);
  });
  it("explains a source refusal", () => {
    expect(explainResult("FAILED", "rejected by source: 400 Bad Request")).toMatch(/refused the write/);
  });
  it("tells the user that an unknown outcome was not retried", () => {
    expect(explainResult("UNKNOWN", "outcome unknown: timeout")).toMatch(/not retried/);
  });
  it("returns null when there is no result", () => {
    expect(explainResult("PENDING", undefined)).toBeNull();
  });
});

describe("grouping and audit filters", () => {
  it("groups actions by approval status, keeping empty groups", () => {
    const g = groupByStatus([{ approvalStatus: "PENDING" }, { approvalStatus: "EXECUTED" }, { approvalStatus: "PENDING" }]);
    expect(g["PENDING"]).toHaveLength(2);
    expect(g["REJECTED"]).toEqual([]);
  });
  const entries = [
    { actionType: "APPROVED", outcome: "SUCCESS", actorId: "demo-bob", targetId: "REL-1", timestamp: "2026-12-22T10:00:00.000Z" },
    { actionType: "APPROVAL_DENIED", outcome: "DENIED", actorId: "demo-carol", targetId: "REL-1", timestamp: "2026-12-22T09:00:00.000Z" },
    { actionType: "EXECUTION_SUCCESS", outcome: "SUCCESS", actorId: "demo-dave", targetId: "OPS-8", timestamp: "2026-12-22T11:00:00.000Z" },
  ];
  it("sorts newest first by default order and oldest first when asked", () => {
    expect(filterAudit(entries, { order: "newest" }).map((e) => e.actionType)[0]).toBe("EXECUTION_SUCCESS");
    expect(filterAudit(entries, { order: "oldest" }).map((e) => e.actionType)[0]).toBe("APPROVAL_DENIED");
  });
  it("filters by outcome and actor and free text", () => {
    expect(filterAudit(entries, { order: "newest", outcome: "DENIED" })).toHaveLength(1);
    expect(filterAudit(entries, { order: "newest", actor: "demo-dave" })).toHaveLength(1);
    expect(filterAudit(entries, { order: "newest", text: "ops-8" })).toHaveLength(1);
  });
});
