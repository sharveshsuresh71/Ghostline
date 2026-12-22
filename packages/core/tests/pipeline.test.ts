import { describe, it, expect } from "vitest";
import { runDetection } from "../src/index.js";
import { doneIssue, issue, snapshot, link, comment } from "./fixtures/builders.js";

describe("detection pipeline safety and determinism", () => {
  const release = issue({ id: "r1", key: "REL-1", projectId: "p-rel", issueType: "Release", status: "Ready" });
  const review = issue({ id: "s1", key: "SEC-7", projectId: "p-sec", parentId: "r1", labels: ["security-review"] });

  it("excludes records from another workspace and reports only ids and reasons", () => {
    const out = runDetection(snapshot({ issues: [release, review], access: { s1: { workspaceId: "ws-2" } } }));
    expect(out.excluded).toContainEqual({ recordId: "s1", kind: "ISSUE", reason: "WORKSPACE_MISMATCH" });
    expect(out.findings).toHaveLength(0);
  });

  it("excludes records that cannot be verified", () => {
    const out = runDetection(snapshot({ issues: [release, review], access: { s1: { verifiable: false } } }));
    expect(out.excluded).toContainEqual({ recordId: "s1", kind: "ISSUE", reason: "UNVERIFIABLE" });
    expect(out.findings).toHaveLength(0);
  });

  it("drops comments and links whose endpoints are not visible", () => {
    const infra = issue({ id: "i1", key: "OPS-8", projectId: "p-ops" });
    const out = runDetection(
      snapshot({
        issues: [release, infra],
        links: [link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "i1", targetIssueId: "r1" })],
        comments: [comment({ id: "c1", issueId: "i1", body: "x" })],
        access: { i1: { accessible: false } },
      }),
    );
    expect(out.excluded).toContainEqual({ recordId: "l1", kind: "LINK", reason: "ENDPOINT_NOT_VISIBLE" });
    expect(out.excluded).toContainEqual({ recordId: "c1", kind: "COMMENT", reason: "ENDPOINT_NOT_VISIBLE" });
    expect(out.findings.filter((f) => f.finding.ruleId === "HD-001")).toHaveLength(0);
  });

  it("every finding carries rule id, version, severity, explanation and verified evidence", () => {
    const out = runDetection(snapshot({ issues: [release, review] }));
    expect(out.findings.length).toBeGreaterThan(0);
    for (const { finding, evidence } of out.findings) {
      expect(finding.ruleId).toMatch(/^(RG|HD|KI|SR)-\d{3}$/);
      expect(finding.ruleVersion).toBeGreaterThanOrEqual(1);
      expect(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).toContain(finding.severity);
      expect(finding.explanation.length).toBeGreaterThan(0);
      expect(finding.lastVerifiedAt).toBeInstanceOf(Date);
      expect(evidence.length).toBeGreaterThan(0);
      for (const ev of evidence) {
        expect(ev.findingId).toBe(finding.id);
        expect(ev.sourceUpdatedAt).toBeInstanceOf(Date);
        expect(ev.capturedAt).toBeInstanceOf(Date);
      }
    }
  });

  it("is deterministic: same input yields identical output", () => {
    const input = snapshot({ issues: [release, review, doneIssue({ id: "d", key: "OPS-1", projectId: "p-ops" })] });
    expect(runDetection(input)).toEqual(runDetection(input));
  });

  it("does not mutate the input snapshot", () => {
    const input = snapshot({ issues: [release, review] });
    const before = JSON.stringify(input);
    runDetection(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("consistent lifecycle across all four detectors", () => {
  it("every detector family produces findings that satisfy the same invariants", () => {
    const release = issue({ id: "r1", key: "REL-1", projectId: "p-rel", issueType: "Release", status: "Ready", components: ["auth"] });
    const review = issue({ id: "s1", key: "SEC-7", projectId: "p-sec", parentId: "r1", labels: ["security-review"] });
    const app = issue({ id: "a1", key: "REL-3", projectId: "p-rel", priority: "HIGH", description: "Blocked on DNS. Depends on OPS-999." });
    const infra = issue({ id: "i1", key: "OPS-8", projectId: "p-ops", components: ["auth"] });
    const orphan = issue({ id: "o1", key: "OPS-9", projectId: "p-ops", priority: "HIGHEST", assigneeId: null });
    const out = runDetection(
      snapshot({
        issues: [release, review, app, infra, orphan],
        links: [link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "i1", targetIssueId: "a1" })],
        comments: [
          comment({ id: "c1", issueId: "a1", body: "Security concern about tokens.", authorId: "alice" }),
          ...Array.from({ length: 6 }, (_, n) => comment({ id: `k${n}`, issueId: "i1", body: "ok", authorId: "alice" })),
        ],
      }),
      { config: { criticalComponents: ["auth"] } },
    );

    const families = new Set(out.findings.map((f) => f.finding.detectorType));
    expect(families).toEqual(new Set(["REALITY_GAP", "HIDDEN_DEPENDENCY", "KNOWLEDGE_ISLAND", "SILENT_RISK"]));

    const visibleIds = new Set(["r1", "s1", "a1", "i1", "o1", "c1", "k0", "k1", "k2", "k3", "k4", "k5", "l1"]);
    for (const { finding, evidence } of out.findings) {
      expect(finding.workspaceId).toBe("ws-1");
      expect(finding.lastVerifiedAt).toBeInstanceOf(Date);
      expect(["OPEN", "NEEDS_RECHECK"]).toContain(finding.status);
      expect(evidence.length).toBeGreaterThan(0);
      expect(new Set(evidence.map((e) => e.id)).size).toBe(evidence.length);
      for (const ev of evidence) {
        expect(ev.findingId).toBe(finding.id);
        expect(visibleIds.has(ev.sourceId)).toBe(true);
      }
    }
    // Same subject and rule yields a single finding id across the run.
    const ids = out.findings.map((f) => f.finding.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
