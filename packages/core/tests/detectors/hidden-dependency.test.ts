import { describe, it, expect } from "vitest";
import { runDetection } from "../../src/index.js";
import { comment, daysAgo, doneIssue, issue, link, snapshot } from "../fixtures/builders.js";

const rule = (out: ReturnType<typeof runDetection>, ruleId: string) => out.findings.filter((f) => f.finding.ruleId === ruleId);

// Scenario 3: cross-project unfinished dependency => Hidden Dependency.
describe("HD-001 cross-project unfinished dependency", () => {
  const app = issue({ id: "a1", key: "REL-3", projectId: "p-rel", priority: "HIGH" });
  const infra = issue({ id: "i1", key: "OPS-8", projectId: "p-ops", status: "In Progress" });

  it("positive: explicit BLOCKS link from unfinished OPS issue to REL issue", () => {
    const out = runDetection(
      snapshot({
        issues: [app, infra],
        links: [link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "i1", targetIssueId: "a1" })],
      }),
    );
    const hits = rule(out, "HD-001");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.finding.severity).toBe("HIGH");
    expect(hits[0]?.evidence.map((e) => e.sourceType)).toContain("JIRA_LINK");
    expect(hits[0]?.finding.explanation).toContain("not a text mention");
  });

  it("positive: DEPENDS_ON link is normalized so the target is the blocker", () => {
    const out = runDetection(
      snapshot({
        issues: [app, infra],
        links: [link({ id: "l1", linkType: "DEPENDS_ON", sourceIssueId: "a1", targetIssueId: "i1" })],
      }),
    );
    const hits = rule(out, "HD-001");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.finding.id).toBe("HD-001:i1|a1");
  });

  // Scenario 4: completed dependency => no active dependency warning.
  it("negative: completed blocker produces no active dependency warning", () => {
    const doneInfra = doneIssue({ id: "i1", key: "OPS-8", projectId: "p-ops" });
    const out = runDetection(
      snapshot({
        issues: [app, doneInfra],
        links: [link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "i1", targetIssueId: "a1" })],
      }),
    );
    expect(rule(out, "HD-001")).toHaveLength(0);
  });

  it("negative: same-project blocker is not a cross-project dependency", () => {
    const sameProject = issue({ id: "i1", key: "REL-8", projectId: "p-rel" });
    const out = runDetection(
      snapshot({
        issues: [app, sameProject],
        links: [link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "i1", targetIssueId: "a1" })],
      }),
    );
    expect(rule(out, "HD-001")).toHaveLength(0);
  });

  it("negative: text mention is not treated as a confirmed blocker", () => {
    const out = runDetection(
      snapshot({
        issues: [app, infra],
        comments: [comment({ id: "c1", issueId: "a1", body: "Waiting on OPS-8 before we ship." })],
      }),
    );
    expect(rule(out, "HD-001")).toHaveLength(0);
    expect(rule(out, "HD-002")).toHaveLength(0);
  });

  it("dedupes duplicate links to one finding", () => {
    const out = runDetection(
      snapshot({
        issues: [app, infra],
        links: [
          link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "i1", targetIssueId: "a1" }),
          link({ id: "l2", linkType: "BLOCKS", sourceIssueId: "i1", targetIssueId: "a1" }),
        ],
      }),
    );
    expect(rule(out, "HD-001")).toHaveLength(1);
  });

  it("negative: relates-to link is not a blocking relationship", () => {
    const out = runDetection(
      snapshot({
        issues: [app, infra],
        links: [link({ id: "l1", linkType: "RELATES_TO", sourceIssueId: "i1", targetIssueId: "a1" })],
      }),
    );
    expect(rule(out, "HD-001")).toHaveLength(0);
  });
});

describe("HD-002 unresolved referenced issue", () => {
  it("positive: reference to a known project key that does not exist", () => {
    const app = issue({ id: "a1", key: "REL-3", projectId: "p-rel", description: "Cutover depends on OPS-999." });
    const hits = runDetection(snapshot({ issues: [app] })).findings.filter((f) => f.finding.ruleId === "HD-002");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.finding.confidence).toBe("LOW");
    expect(hits[0]?.finding.severity).toBe("LOW");
  });
  it("negative: referenced issue exists", () => {
    const app = issue({ id: "a1", key: "REL-3", projectId: "p-rel", description: "See OPS-8." });
    const infra = issue({ id: "i1", key: "OPS-8", projectId: "p-ops" });
    expect(runDetection(snapshot({ issues: [app, infra] })).findings.filter((f) => f.finding.ruleId === "HD-002")).toHaveLength(0);
  });
  it("negative: referenced issue is restricted, so its existence is not disclosed", () => {
    const app = issue({ id: "a1", key: "REL-3", projectId: "p-rel", description: "See OPS-77." });
    const out = runDetection(snapshot({ issues: [app], restrictedIssueKeys: ["OPS-77"] }));
    expect(out.findings.filter((f) => f.finding.ruleId === "HD-002")).toHaveLength(0);
  });
  it("negative: non-project tokens such as UTF-8 are ignored", () => {
    const app = issue({ id: "a1", key: "REL-3", projectId: "p-rel", description: "Encode as UTF-8 and ISO-8601." });
    expect(runDetection(snapshot({ issues: [app] })).findings).toHaveLength(0);
  });
});

describe("HD-003 cross-project blocker chain", () => {
  // A (REL) <- B (SEC) <- C (OPS): every issue is unfinished and a link crosses projects.
  const a = issue({ id: "a1", key: "REL-1", projectId: "p-rel" });
  const b = issue({ id: "b1", key: "SEC-2", projectId: "p-sec" });
  const c = issue({ id: "c1", key: "OPS-3", projectId: "p-ops" });
  const links = [
    link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "b1", targetIssueId: "a1" }),
    link({ id: "l2", linkType: "BLOCKS", sourceIssueId: "c1", targetIssueId: "b1" }),
  ];

  it("positive: two-link cross-project chain is flagged", () => {
    const hits = runDetection(snapshot({ issues: [a, b, c], links })).findings.filter((f) => f.finding.ruleId === "HD-003");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.finding.id).toBe("HD-003:a1");
    expect(hits[0]?.finding.explanation).toContain("OPS-3");
  });

  it("negative: completed middle link breaks the chain", () => {
    const bDone = doneIssue({ id: "b1", key: "SEC-2", projectId: "p-sec" });
    const hits = runDetection(snapshot({ issues: [a, bDone, c], links })).findings.filter((f) => f.finding.ruleId === "HD-003");
    expect(hits).toHaveLength(0);
  });

  it("negative: single-project chain is not cross-project", () => {
    const b2 = issue({ id: "b1", key: "REL-2", projectId: "p-rel" });
    const c2 = issue({ id: "c1", key: "REL-3", projectId: "p-rel" });
    const hits = runDetection(snapshot({ issues: [a, b2, c2], links })).findings.filter((f) => f.finding.ruleId === "HD-003");
    expect(hits).toHaveLength(0);
  });

  it("terminates on a cycle without emitting a chain", () => {
    const cycle = [
      link({ id: "x1", linkType: "BLOCKS", sourceIssueId: "b1", targetIssueId: "a1" }),
      link({ id: "x2", linkType: "BLOCKS", sourceIssueId: "a1", targetIssueId: "b1" }),
    ];
    const out = runDetection(snapshot({ issues: [a, b], links: cycle }));
    expect(out.findings.filter((f) => f.finding.ruleId === "HD-003")).toHaveLength(0);
    expect(out.findings.filter((f) => f.finding.ruleId === "HD-001").length).toBeGreaterThan(0);
  });
});

describe("stale hidden dependency evidence", () => {
  it("link older than the stale window is marked NEEDS_RECHECK", () => {
    const app = issue({ id: "a1", key: "REL-3", projectId: "p-rel" });
    const infra = issue({ id: "i1", key: "OPS-8", projectId: "p-ops" });
    const out = runDetection(
      snapshot({
        issues: [app, infra],
        links: [link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "i1", targetIssueId: "a1", updatedAt: daysAgo(400) })],
      }),
    );
    expect(out.findings.find((f) => f.finding.ruleId === "HD-001")?.finding.status).toBe("NEEDS_RECHECK");
  });
});
