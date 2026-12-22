import { describe, it, expect } from "vitest";
import { DependencyGraph, analyzeImpact, DEFAULT_IMPACT_WEIGHTS } from "../../src/index.js";

// X (REL, MEDIUM) blocks Y (SEC, HIGH) blocks Z (OPS, MEDIUM) blocks Release R.
function fixture(): DependencyGraph {
  const g = new DependencyGraph();
  g.addNode({ id: "x", kind: "ISSUE", projectId: "p-rel", priority: "MEDIUM" });
  g.addNode({ id: "y", kind: "ISSUE", projectId: "p-sec", priority: "HIGH" });
  g.addNode({ id: "z", kind: "ISSUE", projectId: "p-ops", priority: "MEDIUM" });
  g.addNode({ id: "r", kind: "RELEASE" });
  g.addEdge("x", "y", "BLOCKS");
  g.addEdge("y", "z", "BLOCKS");
  g.addEdge("z", "r", "BLOCKS");
  return g;
}

describe("analyzeImpact", () => {
  it("returns explainable components and affected sets", () => {
    const report = analyzeImpact(fixture(), "x");
    expect(report.components.downstreamCount).toBe(3);
    expect(report.affectedIssues.sort()).toEqual(["y", "z"]);
    expect(report.affectedProjects).toEqual(["p-ops", "p-sec"]);
    expect(report.affectedReleases).toEqual(["r"]);
    expect(report.components.maxAffectedPriority).toBe("HIGH");
  });

  it("computes the score from the documented weights", () => {
    const report = analyzeImpact(fixture(), "x");
    const w = DEFAULT_IMPACT_WEIGHTS;
    const expected = w.downstream * 0.3 + w.projects * 0.4 + w.releases * (1 / 3) + w.priority * 0.75;
    expect(report.score).toBe(Math.round(expected * 100));
    expect(report.score).toBeGreaterThanOrEqual(0);
    expect(report.score).toBeLessThanOrEqual(100);
  });

  it("returns explainable paths and never claims a probability", () => {
    const report = analyzeImpact(fixture(), "x");
    expect(report.paths).toContainEqual(["x", "y", "z", "r"]);
    expect(report.explanation).toContain("not a statistically validated probability of failure");
  });

  it("isolated node has score 0 and no affected sets", () => {
    const g = new DependencyGraph();
    g.addNode({ id: "lonely", kind: "ISSUE", projectId: "p" });
    const report = analyzeImpact(g, "lonely");
    expect(report.score).toBe(0);
    expect(report.affectedIssues).toEqual([]);
  });

  it("rejects weights that do not sum to 1", () => {
    expect(() => analyzeImpact(fixture(), "x", { downstream: 1, projects: 1, releases: 0, priority: 0 })).toThrow(/sum to 1/);
  });

  it("saturates count and priority components; no releases gives 80", () => {
    const g = new DependencyGraph();
    g.addNode({ id: "root", kind: "ISSUE", projectId: "p0", priority: "HIGHEST" });
    for (let i = 0; i < 40; i++) {
      g.addNode({ id: `c${i}`, kind: "ISSUE", projectId: `p${i}`, priority: "HIGHEST" });
      g.addEdge("root", `c${i}`, "BLOCKS");
    }
    const report = analyzeImpact(g, "root");
    // downstream 0.35 + projects 0.25 + priority 0.20 = 0.80; releases contribute 0 here.
    expect(report.score).toBe(80);
  });
});
