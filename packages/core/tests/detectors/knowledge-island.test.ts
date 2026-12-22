import { describe, it, expect } from "vitest";
import { runDetection } from "../../src/index.js";
import { activity, comment, daysAgo, doc, issue, snapshot } from "../fixtures/builders.js";

const CFG = { criticalComponents: ["auth"] };
const rule = (out: ReturnType<typeof runDetection>, id: string) => out.findings.filter((f) => f.finding.ruleId === id);

function authIssues() {
  return [
    issue({ id: "a1", key: "REL-1", projectId: "p-rel", components: ["auth"] }),
    issue({ id: "a2", key: "REL-2", projectId: "p-rel", components: ["auth"] }),
  ];
}
function commentsBy(author: string | undefined, count: number, issueId: string, startId: number, at = daysAgo(1)) {
  return Array.from({ length: count }, (_, i) =>
    comment({
      id: `c${startId + i}`,
      issueId,
      body: "routine update",
      ...(author !== undefined ? { authorId: author } : {}),
      updatedAt: at,
    }),
  );
}

describe("KI-001 critical component with concentrated activity", () => {
  it("positive: six of six attributable events from one contributor", () => {
    const out = runDetection(
      snapshot({
        issues: authIssues(),
        comments: [...commentsBy("alice", 3, "a1", 1), ...commentsBy("alice", 3, "a2", 4)],
      }),
      { config: CFG },
    );
    const hits = rule(out, "KI-001");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.finding.severity).toBe("HIGH");
    expect(hits[0]?.finding.explanation).toContain("not a judgment about any person");
    expect(hits[0]?.finding.explanation).not.toContain("alice");
  });

  it("negative: limited data is not reported as concentration", () => {
    const out = runDetection(snapshot({ issues: authIssues(), comments: commentsBy("alice", 2, "a1", 1) }), { config: CFG });
    expect(rule(out, "KI-001")).toHaveLength(0);
  });

  it("negative: balanced contributions below the threshold", () => {
    const out = runDetection(
      snapshot({
        issues: authIssues(),
        comments: [...commentsBy("alice", 3, "a1", 1), ...commentsBy("bob", 3, "a2", 4)],
      }),
      { config: CFG },
    );
    expect(rule(out, "KI-001")).toHaveLength(0);
  });

  it("negative: concentrated activity in a non-critical component", () => {
    const out = runDetection(
      snapshot({
        issues: authIssues(),
        comments: commentsBy("alice", 6, "a1", 1),
      }),
      { config: { criticalComponents: ["billing"] } },
    );
    expect(rule(out, "KI-001")).toHaveLength(0);
  });

  it("negative: activity outside the window is ignored", () => {
    const out = runDetection(
      snapshot({
        issues: authIssues(),
        comments: commentsBy("alice", 6, "a1", 1, daysAgo(200)),
      }),
      { config: CFG },
    );
    expect(rule(out, "KI-001")).toHaveLength(0);
  });

  it("negative: events without an attributable author are never counted as one contributor", () => {
    const out = runDetection(
      snapshot({
        issues: authIssues(),
        comments: commentsBy(undefined, 8, "a1", 1),
      }),
      { config: CFG },
    );
    expect(rule(out, "KI-001")).toHaveLength(0);
  });

  it("negative: concentration is not reported when the component is off by default", () => {
    const out = runDetection(snapshot({ issues: authIssues(), comments: commentsBy("alice", 6, "a1", 1) }));
    expect(rule(out, "KI-001")).toHaveLength(0);
  });
});

describe("KI-002 documentation with low contributor diversity", () => {
  const page = doc({ id: "pg1", title: "Cutover runbook", labels: [], linkedIssueIds: [] });
  const edits = (actor: string, n: number, start: number) =>
    Array.from({ length: n }, (_, i) => activity({ id: `e${start + i}`, kind: "EDIT", targetId: "pg1", actorId: actor }));

  it("positive: four edits by one contributor", () => {
    const hits = rule(runDetection(snapshot({ documents: [page], activity: edits("alice", 4, 1) })), "KI-002");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.evidence[0]?.sourceType).toBe("CONFLUENCE_PAGE");
  });
  it("negative: two contributors", () => {
    const out = runDetection(snapshot({ documents: [page], activity: [...edits("alice", 2, 1), ...edits("bob", 2, 3)] }));
    expect(rule(out, "KI-002")).toHaveLength(0);
  });
  it("negative: too few edits to assess", () => {
    expect(rule(runDetection(snapshot({ documents: [page], activity: edits("alice", 2, 1) })), "KI-002")).toHaveLength(0);
  });
  it("negative: edits on a document the user cannot access are withheld", () => {
    const out = runDetection(
      snapshot({
        documents: [page],
        activity: edits("alice", 4, 1),
        access: { pg1: { accessible: false } },
      }),
    );
    expect(rule(out, "KI-002")).toHaveLength(0);
    expect(out.excluded.some((e) => e.kind === "DOCUMENT")).toBe(true);
  });
});

describe("KI-003 critical issue with limited ownership coverage", () => {
  it("positive: critical open issue with an empty retrieved assignee field", () => {
    const i = issue({ id: "o1", key: "OPS-5", projectId: "p-ops", priority: "HIGHEST", assigneeId: null });
    expect(rule(runDetection(snapshot({ issues: [i] })), "KI-003")).toHaveLength(1);
  });
  it("negative: assignee field was not retrieved, so ownership is unknown rather than absent", () => {
    const i = issue({ id: "o1", key: "OPS-5", projectId: "p-ops", priority: "HIGHEST" });
    expect(rule(runDetection(snapshot({ issues: [i] })), "KI-003")).toHaveLength(0);
  });
  it("negative: assigned", () => {
    const i = issue({ id: "o1", key: "OPS-5", projectId: "p-ops", priority: "HIGHEST", assigneeId: "alice" });
    expect(rule(runDetection(snapshot({ issues: [i] })), "KI-003")).toHaveLength(0);
  });
  it("negative: completed", () => {
    const i = issue({
      id: "o1",
      key: "OPS-5",
      projectId: "p-ops",
      priority: "HIGHEST",
      assigneeId: null,
      status: "Done",
      statusCategory: "DONE",
    });
    expect(rule(runDetection(snapshot({ issues: [i] })), "KI-003")).toHaveLength(0);
  });
  it("negative: not critical", () => {
    const i = issue({ id: "o1", key: "OPS-5", projectId: "p-ops", priority: "LOW", assigneeId: null });
    expect(rule(runDetection(snapshot({ issues: [i] })), "KI-003")).toHaveLength(0);
  });
});

describe("Knowledge Island configuration and assignee integrity", () => {
  it("thresholds and sample size are adjustable", () => {
    const issues = [issue({ id: "a1", key: "REL-1", projectId: "p-rel", components: ["auth"] })];
    const comments = [
      comment({ id: "c1", issueId: "a1", body: "x", authorId: "alice", updatedAt: daysAgo(1) }),
      comment({ id: "c2", issueId: "a1", body: "x", authorId: "alice", updatedAt: daysAgo(1) }),
      comment({ id: "c3", issueId: "a1", body: "x", authorId: "bob", updatedAt: daysAgo(1) }),
    ];
    // Default: 3 events is below the minimum of 5, so nothing is reported.
    expect(rule(runDetection(snapshot({ issues, comments })), "KI-001")).toHaveLength(0);
    // Lowered sample size and threshold: 2 of 3 (67%) is reported.
    const tuned = runDetection(snapshot({ issues, comments }), {
      config: { criticalComponents: ["auth"], minContributionEvents: 3, concentrationThreshold: 0.6 },
    });
    expect(rule(tuned, "KI-001")).toHaveLength(1);
  });

  it("invalid configuration is rejected rather than silently disabling detection", () => {
    expect(() => runDetection(snapshot({}), { config: { concentrationThreshold: 1.5 } })).toThrow(/concentrationThreshold/);
    expect(() => runDetection(snapshot({}), { config: { minContributionEvents: 0 } })).toThrow(/minContributionEvents/);
    expect(() => runDetection(snapshot({}), { config: { activityWindowMs: -1 } })).toThrow(/activityWindowMs/);
  });

  it("an empty-string assignee is not treated as unassigned", () => {
    const i = issue({ id: "o1", key: "OPS-5", projectId: "p-ops", priority: "HIGHEST", assigneeId: "" });
    expect(rule(runDetection(snapshot({ issues: [i] })), "KI-003")).toHaveLength(0);
  });

  it("null assignee on an unverifiable record produces no finding and no evidence", () => {
    const i = issue({ id: "o1", key: "OPS-5", projectId: "p-ops", priority: "HIGHEST", assigneeId: null });
    const out = runDetection(snapshot({ issues: [i], access: { o1: { verifiable: false } } }));
    expect(rule(out, "KI-003")).toHaveLength(0);
    expect(out.excluded).toContainEqual({ recordId: "o1", kind: "ISSUE", reason: "UNVERIFIABLE" });
  });
});
