import { describe, it, expect } from "vitest";
import { runDetection } from "../../src/index.js";
import { daysAgo, doc, doneIssue, issue, snapshot } from "../fixtures/builders.js";

const rule = (out: ReturnType<typeof runDetection>, ruleId: string) => out.findings.filter((f) => f.finding.ruleId === ruleId);

// Scenario 1: release Ready + required security review in progress => Reality Gap.
describe("RG-001 release readiness contradiction", () => {
  const release = issue({
    id: "r1",
    key: "REL-1",
    projectId: "p-rel",
    issueType: "Release",
    status: "Ready for Release",
    statusCategory: "IN_PROGRESS",
  });
  it("positive: flags a ready release with an open required security review", () => {
    const review = issue({ id: "s1", key: "SEC-7", projectId: "p-sec", parentId: "r1", labels: ["security-review"], status: "In Review" });
    const out = runDetection(snapshot({ issues: [release, review] }));
    const hits = rule(out, "RG-001");
    expect(hits).toHaveLength(1);
    const f = hits[0]!;
    expect(f.finding.severity).toBe("HIGH");
    expect(f.finding.ruleVersion).toBe(1);
    expect(f.finding.status).toBe("OPEN");
    expect(f.finding.explanation).toContain("SEC-7");
    expect(f.evidence.map((e) => e.sourceId).sort()).toEqual(["r1", "s1"]);
    expect(f.evidence.every((e) => e.sourceUpdatedAt !== undefined && e.capturedAt !== undefined)).toBe(true);
  });

  // Scenario 2: release Ready + review complete => no Reality Gap.
  it("negative: no finding when the required review is Done", () => {
    const review = doneIssue({ id: "s1", key: "SEC-7", projectId: "p-sec", parentId: "r1", labels: ["security-review"] });
    const out = runDetection(snapshot({ issues: [release, review] }));
    expect(rule(out, "RG-001")).toHaveLength(0);
  });

  it("negative: no finding when the release is not in a ready status", () => {
    const planning = { ...release, status: "Planning" };
    const review = issue({ id: "s1", key: "SEC-7", projectId: "p-sec", parentId: "r1", labels: ["security-review"] });
    expect(rule(runDetection(snapshot({ issues: [planning, review] })), "RG-001")).toHaveLength(0);
  });

  it("negative: open child without the required review label is not a security review", () => {
    const other = issue({ id: "s1", key: "REL-9", projectId: "p-rel", parentId: "r1", labels: [] });
    expect(rule(runDetection(snapshot({ issues: [release, other] })), "RG-001")).toHaveLength(0);
  });

  it("negative: inaccessible review is withheld, so no finding and no leaked summary", () => {
    const review = issue({
      id: "s1",
      key: "SEC-7",
      projectId: "p-sec",
      parentId: "r1",
      labels: ["security-review"],
      summary: "CONFIDENTIAL-VULN",
    });
    const out = runDetection(snapshot({ issues: [release, review], access: { s1: { accessible: false } } }));
    expect(rule(out, "RG-001")).toHaveLength(0);
    expect(out.excluded).toContainEqual({ recordId: "s1", kind: "ISSUE", reason: "INACCESSIBLE" });
    expect(JSON.stringify(out)).not.toContain("CONFIDENTIAL-VULN");
  });

  it("stale: review updated long ago is flagged NEEDS_RECHECK", () => {
    const review = issue({
      id: "s1",
      key: "SEC-7",
      projectId: "p-sec",
      parentId: "r1",
      labels: ["security-review"],
      updatedAt: daysAgo(200),
    });
    const out = runDetection(snapshot({ issues: [release, review] }));
    expect(rule(out, "RG-001")[0]?.finding.status).toBe("NEEDS_RECHECK");
  });
});

describe("RG-002 parent-child completion contradiction", () => {
  it("positive: parent Done with an open required child", () => {
    const parent = doneIssue({ id: "e1", key: "OPS-10", projectId: "p-ops" });
    const child = issue({ id: "e2", key: "OPS-11", projectId: "p-ops", parentId: "e1", status: "In Progress" });
    const hits = rule(runDetection(snapshot({ issues: [parent, child] })), "RG-002");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.finding.severity).toBe("HIGH");
  });
  it("negative: all children Done", () => {
    const parent = doneIssue({ id: "e1", key: "OPS-10", projectId: "p-ops" });
    const child = doneIssue({ id: "e2", key: "OPS-11", projectId: "p-ops", parentId: "e1" });
    expect(rule(runDetection(snapshot({ issues: [parent, child] })), "RG-002")).toHaveLength(0);
  });
  it("negative: open child labeled optional does not block parent completion", () => {
    const parent = doneIssue({ id: "e1", key: "OPS-10", projectId: "p-ops" });
    const child = issue({ id: "e2", key: "OPS-11", projectId: "p-ops", parentId: "e1", labels: ["optional"] });
    expect(rule(runDetection(snapshot({ issues: [parent, child] })), "RG-002")).toHaveLength(0);
  });
  it("negative: open parent is not a contradiction", () => {
    const parent = issue({ id: "e1", key: "OPS-10", projectId: "p-ops" });
    const child = issue({ id: "e2", key: "OPS-11", projectId: "p-ops", parentId: "e1" });
    expect(rule(runDetection(snapshot({ issues: [parent, child] })), "RG-002")).toHaveLength(0);
  });
});

describe("RG-003 required documentation incomplete", () => {
  const issueDone = doneIssue({ id: "d1", key: "OPS-20", projectId: "p-ops" });
  it("positive: Done issue linked to a required doc in review", () => {
    const page = doc({ id: "pg1", title: "Cutover runbook", status: "In Review", labels: ["required-doc"], linkedIssueIds: ["d1"] });
    const hits = rule(runDetection(snapshot({ issues: [issueDone], documents: [page] })), "RG-003");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.evidence.map((e) => e.sourceType).sort()).toEqual(["CONFLUENCE_PAGE", "JIRA_ISSUE"]);
  });
  it("negative: required doc already Approved", () => {
    const page = doc({ id: "pg1", title: "Cutover runbook", status: "Approved", labels: ["required-doc"], linkedIssueIds: ["d1"] });
    expect(rule(runDetection(snapshot({ issues: [issueDone], documents: [page] })), "RG-003")).toHaveLength(0);
  });
  it("negative: document has no recorded status, so approval is not assumed", () => {
    const page = doc({ id: "pg1", title: "Cutover runbook", labels: ["required-doc"], linkedIssueIds: ["d1"] });
    expect(rule(runDetection(snapshot({ issues: [issueDone], documents: [page] })), "RG-003")).toHaveLength(0);
  });
  it("negative: document without the required label", () => {
    const page = doc({ id: "pg1", title: "Notes", status: "Draft", linkedIssueIds: ["d1"] });
    expect(rule(runDetection(snapshot({ issues: [issueDone], documents: [page] })), "RG-003")).toHaveLength(0);
  });
  it("negative: issue not Done", () => {
    const open = issue({ id: "d1", key: "OPS-20", projectId: "p-ops" });
    const page = doc({ id: "pg1", title: "Cutover runbook", status: "Draft", labels: ["required-doc"], linkedIssueIds: ["d1"] });
    expect(rule(runDetection(snapshot({ issues: [open], documents: [page] })), "RG-003")).toHaveLength(0);
  });
});
