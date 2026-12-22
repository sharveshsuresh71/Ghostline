import { describe, it, expect } from "vitest";
import { DependencyGraph } from "../../src/index.js";

const issues = (g: DependencyGraph, ids: string[], projectId = "p") => {
  for (const id of ids) g.addNode({ id, kind: "ISSUE", projectId });
};

describe("DependencyGraph structure", () => {
  it("adds and removes nodes and their incident edges", () => {
    const g = new DependencyGraph();
    issues(g, ["a", "b", "c"]);
    g.addEdge("a", "b", "BLOCKS");
    g.addEdge("b", "c", "BLOCKS");
    expect(g.edgeCount).toBe(2);
    expect(g.removeNode("b")).toBe(true);
    expect(g.edgeCount).toBe(0);
    expect(g.hasNode("b")).toBe(false);
    expect(g.removeNode("missing")).toBe(false);
  });

  it("rejects duplicate node ids", () => {
    const g = new DependencyGraph();
    issues(g, ["a"]);
    expect(() => issues(g, ["a"])).toThrow(/Duplicate node/);
  });

  it("returns false for duplicate edges and removes edges by type", () => {
    const g = new DependencyGraph();
    issues(g, ["a", "b"]);
    expect(g.addEdge("a", "b", "BLOCKS")).toBe(true);
    expect(g.addEdge("a", "b", "BLOCKS")).toBe(false);
    expect(g.edgeCount).toBe(1);
    expect(g.removeEdge("a", "b", "BLOCKS")).toBe(true);
    expect(g.removeEdge("a", "b", "BLOCKS")).toBe(false);
  });

  it("validates edge direction and kinds", () => {
    const g = new DependencyGraph();
    g.addNode({ id: "proj", kind: "PROJECT" });
    issues(g, ["a"]);
    expect(() => g.addEdge("proj", "a", "BLOCKS")).toThrow(/not allowed/);
    expect(() => g.addEdge("a", "a", "BLOCKS")).toThrow(/Self-loops/);
    expect(() => g.addEdge("a", "ghost", "BLOCKS")).toThrow(/Unknown target/);
    expect(g.addEdge("a", "proj", "BELONGS_TO")).toBe(true);
  });
});

describe("traversal", () => {
  it("DEPENDS_ON(a, b) is treated as b blocking a", () => {
    const g = new DependencyGraph();
    issues(g, ["a", "b"]);
    g.addEdge("a", "b", "DEPENDS_ON");
    expect(g.directBlockers("a")).toEqual(["b"]);
    expect(g.directBlocked("b")).toEqual(["a"]);
    expect(g.upstream("a").map((e) => e.nodeId)).toEqual(["b"]);
    expect(g.downstream("b").map((e) => e.nodeId)).toEqual(["a"]);
  });

  it("returns each node once with its shortest path across a diamond", () => {
    // a blocks b and c; both block d.
    const g = new DependencyGraph();
    issues(g, ["a", "b", "c", "d"]);
    g.addEdge("a", "b", "BLOCKS");
    g.addEdge("a", "c", "BLOCKS");
    g.addEdge("b", "d", "BLOCKS");
    g.addEdge("c", "d", "BLOCKS");
    const down = g.downstream("a");
    expect(down.map((e) => e.nodeId)).toEqual(["b", "c", "d"]);
    expect(down.find((e) => e.nodeId === "d")?.path).toEqual(["b", "d"]);
  });

  it("disconnected nodes have no reachable neighbors", () => {
    const g = new DependencyGraph();
    issues(g, ["a", "b", "isolated"]);
    g.addEdge("a", "b", "BLOCKS");
    expect(g.upstream("isolated")).toEqual([]);
    expect(g.downstream("isolated")).toEqual([]);
  });

  it("throws for unknown start nodes", () => {
    const g = new DependencyGraph();
    expect(() => g.downstream("nope")).toThrow(/Unknown node/);
  });

  it("terminates on cycles and does not repeat nodes", () => {
    const g = new DependencyGraph();
    issues(g, ["a", "b", "c"]);
    g.addEdge("a", "b", "BLOCKS");
    g.addEdge("b", "c", "BLOCKS");
    g.addEdge("c", "a", "BLOCKS");
    expect(
      g
        .downstream("a")
        .map((e) => e.nodeId)
        .sort(),
    ).toEqual(["b", "c"]);
  });
});

describe("cycle detection", () => {
  it("finds a two-node cycle", () => {
    const g = new DependencyGraph();
    issues(g, ["a", "b"]);
    g.addEdge("a", "b", "BLOCKS");
    g.addEdge("b", "a", "BLOCKS");
    expect(g.detectCycles()).toEqual([["a", "b"]]);
  });

  it("reports no cycle in an acyclic chain", () => {
    const g = new DependencyGraph();
    issues(g, ["a", "b", "c"]);
    g.addEdge("a", "b", "BLOCKS");
    g.addEdge("b", "c", "BLOCKS");
    expect(g.detectCycles()).toEqual([]);
  });

  it("separates disconnected cycles", () => {
    const g = new DependencyGraph();
    issues(g, ["a", "b", "x", "y"]);
    g.addEdge("a", "b", "BLOCKS");
    g.addEdge("b", "a", "BLOCKS");
    g.addEdge("x", "y", "BLOCKS");
    g.addEdge("y", "x", "BLOCKS");
    expect(g.detectCycles()).toEqual([
      ["a", "b"],
      ["x", "y"],
    ]);
  });

  it("handles a large graph without recursion overflow", () => {
    const g = new DependencyGraph();
    const n = 20_000;
    for (let i = 0; i < n; i++) g.addNode({ id: `n${i}`, kind: "ISSUE", projectId: "p" });
    for (let i = 0; i + 1 < n; i++) g.addEdge(`n${i}`, `n${i + 1}`, "BLOCKS");
    expect(g.detectCycles()).toEqual([]);
    expect(g.downstream("n0")).toHaveLength(n - 1);
  }, 20_000);
});
