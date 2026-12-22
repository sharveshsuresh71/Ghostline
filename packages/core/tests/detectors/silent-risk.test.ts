import { describe, it, expect } from "vitest";
import { runDetection, matchPhrases } from "../../src/index.js";
import { comment, doneIssue, issue, link, snapshot } from "../fixtures/builders.js";

const rule = (out: ReturnType<typeof runDetection>, id: string) => out.findings.filter((f) => f.finding.ruleId === id);

describe("phrase matching with negation and resolution handling", () => {
  it("matches a plain phrase", () => {
    expect(matchPhrases("We are blocked on the vendor.").map((h) => h.phrase)).toEqual(["blocked on"]);
  });
  it("ignores negated phrases", () => {
    expect(matchPhrases("Not blocked on anything now.")).toEqual([]);
    expect(matchPhrases("No workaround needed.")).toEqual([]);
  });
  it("ignores resolved sentences", () => {
    expect(matchPhrases("The vendor delay was resolved last week.")).toEqual([]);
  });
  it("does not treat 'unresolved' as 'resolved'", () => {
    expect(matchPhrases("Still unresolved in staging.").map((h) => h.phrase)).toEqual(["unresolved"]);
  });
});

describe("SR-001 blocked language without blocker", () => {
  it("positive: blocked language with no blocker link or risk label", () => {
    const i = issue({ id: "x1", key: "REL-1", projectId: "p-rel", description: "We are blocked on the vendor API key." });
    const hits = rule(runDetection(snapshot({ issues: [i] })), "SR-001");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.finding.confidence).toBe("MEDIUM");
    expect(hits[0]?.evidence[0]?.excerpt).toContain("blocked on");
  });
  it("positive: 'not sure' is recorded with LOW confidence", () => {
    const i = issue({ id: "x1", key: "REL-1", projectId: "p-rel", description: "Not sure this works in prod." });
    const hits = rule(runDetection(snapshot({ issues: [i] })), "SR-001");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.finding.confidence).toBe("LOW");
  });
  it("negative: negated phrase (false-positive guard)", () => {
    const i = issue({ id: "x1", key: "REL-1", projectId: "p-rel", description: "Not blocked on anything now." });
    expect(rule(runDetection(snapshot({ issues: [i] })), "SR-001")).toHaveLength(0);
  });
  it("negative: resolved context", () => {
    const i = issue({ id: "x1", key: "REL-1", projectId: "p-rel", description: "The vendor delay was resolved." });
    expect(rule(runDetection(snapshot({ issues: [i] })), "SR-001")).toHaveLength(0);
  });
  it("negative: a blocker link is present (no duplicate risk)", () => {
    const i = issue({ id: "x1", key: "REL-1", projectId: "p-rel", description: "Blocked on DNS change." });
    const other = issue({ id: "x2", key: "OPS-2", projectId: "p-ops" });
    const out = runDetection(
      snapshot({
        issues: [i, other],
        links: [link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "x2", targetIssueId: "x1" })],
      }),
    );
    expect(rule(out, "SR-001")).toHaveLength(0);
  });
  it("negative: tracked by a risk label", () => {
    const i = issue({ id: "x1", key: "REL-1", projectId: "p-rel", description: "Blocked on DNS change.", labels: ["risk"] });
    expect(rule(runDetection(snapshot({ issues: [i] })), "SR-001")).toHaveLength(0);
  });
  it("negative: completed issue", () => {
    const i = doneIssue({ id: "x1", key: "REL-1", projectId: "p-rel", description: "Was blocked on DNS." });
    expect(rule(runDetection(snapshot({ issues: [i] })), "SR-001")).toHaveLength(0);
  });
  it("de-duplicates: multiple phrases on one issue give one finding with combined evidence", () => {
    const i = issue({ id: "x1", key: "REL-1", projectId: "p-rel", description: "Waiting for vendor. Blocked on DNS." });
    const hits = rule(runDetection(snapshot({ issues: [i] })), "SR-001");
    expect(hits).toHaveLength(1);
    // One finding, but each matched sentence is cited as its own exact span within the same record.
    expect(hits[0]?.evidence).toHaveLength(2);
    expect(hits[0]?.evidence.every((e) => e.sourceId === "x1")).toBe(true);
    expect(hits[0]?.finding.explanation).toContain('"blocked on"');
    expect(hits[0]?.finding.explanation).toContain('"waiting for"');
  });
});

describe("SR-002 security concern without tracked risk", () => {
  it("positive: security concern in a comment, no risk issue", () => {
    const i = issue({ id: "s1", key: "SEC-4", projectId: "p-sec" });
    const c = comment({ id: "c1", issueId: "s1", body: "This raises a security concern for the login flow." });
    const hits = rule(runDetection(snapshot({ issues: [i], comments: [c] })), "SR-002");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.finding.severity).toBe("HIGH");
    expect(hits[0]?.evidence[0]?.sourceType).toBe("JIRA_COMMENT");
  });
  it("negative: linked Risk-type issue is the tracked risk", () => {
    const i = issue({ id: "s1", key: "SEC-4", projectId: "p-sec", description: "Security concern in login." });
    const risk = issue({ id: "r1", key: "SEC-9", projectId: "p-sec", issueType: "Risk" });
    const out = runDetection(
      snapshot({
        issues: [i, risk],
        links: [link({ id: "l1", linkType: "RELATES_TO", sourceIssueId: "s1", targetIssueId: "r1" })],
      }),
    );
    expect(rule(out, "SR-002")).toHaveLength(0);
  });
  it("negative: negated concern", () => {
    const i = issue({ id: "s1", key: "SEC-4", projectId: "p-sec", description: "There is no security concern here." });
    expect(rule(runDetection(snapshot({ issues: [i] })), "SR-002")).toHaveLength(0);
  });
  it("negative: risk label present", () => {
    const i = issue({ id: "s1", key: "SEC-4", projectId: "p-sec", description: "Security concern.", labels: ["risk"] });
    expect(rule(runDetection(snapshot({ issues: [i] })), "SR-002")).toHaveLength(0);
  });
});

describe("SR-003 temporary workaround without linked follow-up", () => {
  it("positive: temporary fix with no follow-up", () => {
    const i = issue({ id: "w1", key: "OPS-3", projectId: "p-ops", description: "Temporary fix: retry disabled." });
    expect(rule(runDetection(snapshot({ issues: [i] })), "SR-003")).toHaveLength(1);
  });
  it("negative: linked follow-up issue", () => {
    const i = issue({ id: "w1", key: "OPS-3", projectId: "p-ops", description: "Temporary fix: retry disabled." });
    const f = issue({ id: "w2", key: "OPS-4", projectId: "p-ops" });
    const out = runDetection(
      snapshot({
        issues: [i, f],
        links: [link({ id: "l1", linkType: "RELATES_TO", sourceIssueId: "w1", targetIssueId: "w2" })],
      }),
    );
    expect(rule(out, "SR-003")).toHaveLength(0);
  });
  it("negative: follow-up label", () => {
    const i = issue({ id: "w1", key: "OPS-3", projectId: "p-ops", description: "Temporary fix.", labels: ["follow-up"] });
    expect(rule(runDetection(snapshot({ issues: [i] })), "SR-003")).toHaveLength(0);
  });
  it("negative: negated workaround", () => {
    const i = issue({ id: "w1", key: "OPS-3", projectId: "p-ops", description: "No workaround needed." });
    expect(rule(runDetection(snapshot({ issues: [i] })), "SR-003")).toHaveLength(0);
  });
});

describe("Silent Risk evidence fidelity", () => {
  const description = "Our build is stable. We are blocked on the vendor API key.   \nDeploy tomorrow.";
  const updatedAt = new Date("2026-12-10T00:00:00.000Z");
  const i = issue({
    id: "x1",
    key: "REL-1",
    projectId: "p-rel",
    description,
    updatedAt,
    sourceUrl: "https://example.atlassian.net/browse/REL-1",
  });

  it("excerpt is the exact substring of the source at the recorded location", () => {
    const hit = rule(runDetection(snapshot({ issues: [i] })), "SR-001")[0];
    expect(hit).toBeDefined();
    const ev = hit!.evidence[0]!;
    expect(ev.excerpt).toBe("We are blocked on the vendor API key.");
    expect(description.slice(ev.location!.start, ev.location!.end)).toBe(ev.excerpt);
    expect(ev.location!.field).toBe("description");
    expect(ev.truncated).toBeUndefined();
  });

  it("preserves timestamp and source URL on the evidence", () => {
    const ev = rule(runDetection(snapshot({ issues: [i] })), "SR-001")[0]!.evidence[0]!;
    expect(ev.sourceUpdatedAt?.toISOString()).toBe(updatedAt.toISOString());
    expect(ev.sourceUrl).toBe("https://example.atlassian.net/browse/REL-1");
  });

  it("marks comment evidence with comment location and the comment source id", () => {
    const body = "Still unresolved? No. Waiting for legal review.";
    const c = comment({ id: "c9", issueId: "x1", body });
    const out = runDetection(snapshot({ issues: [issue({ id: "x1", key: "REL-1", projectId: "p-rel" })], comments: [c] }));
    const ev = rule(out, "SR-001")[0]!.evidence[0]!;
    expect(ev.sourceType).toBe("JIRA_COMMENT");
    expect(ev.sourceId).toBe("c9");
    expect(ev.location?.field).toBe("comment");
    expect(body.slice(ev.location!.start, ev.location!.end)).toBe(ev.excerpt);
  });

  it("evidence IDs are unique within a finding", () => {
    const i2 = issue({ id: "x2", key: "REL-2", projectId: "p-rel", description: "Waiting for vendor. Blocked on DNS." });
    const out = runDetection(snapshot({ issues: [i2] }));
    const ids = out.findings.flatMap((f) => f.evidence.map((e) => e.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
