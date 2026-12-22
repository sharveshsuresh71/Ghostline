import { describe, it, expect } from "vitest";
import { traverse, projectKeys } from "../src/lib/graph-traversal";

// OPS-8 blocks REL-1; PAY-3 blocks OPS-8; PAY-3 blocks nothing else; NOTE is an unrelated node.
const edges = [
  { id: "l1", source: "OPS-8", target: "REL-1", type: "BLOCKS" },
  { id: "l2", source: "PAY-3", target: "OPS-8", type: "BLOCKS" },
  { id: "l3", source: "A", target: "B", type: "RELATES_TO" },
];

describe("upstream and downstream traversal", () => {
  it("upstream of the release reaches everything that must finish first", () => {
    const r = traverse(edges, "REL-1", "upstream");
    expect([...r.nodes].sort()).toEqual(["OPS-8", "PAY-3", "REL-1"]);
    expect([...r.edges].sort()).toEqual(["l1", "l2"]);
  });

  it("downstream of the payments issue reaches everything it blocks", () => {
    const r = traverse(edges, "PAY-3", "downstream");
    expect([...r.nodes].sort()).toEqual(["OPS-8", "PAY-3", "REL-1"]);
  });

  it("a node with no blockers has an upstream set of only itself", () => {
    expect([...traverse(edges, "PAY-3", "upstream").nodes]).toEqual(["PAY-3"]);
  });

  it("ignores non-blocking relation types", () => {
    expect(traverse(edges, "A", "downstream").nodes.has("B")).toBe(false);
  });

  it("terminates on a cycle", () => {
    const cyc = [
      { id: "x1", source: "P", target: "Q", type: "BLOCKS" },
      { id: "x2", source: "Q", target: "P", type: "BLOCKS" },
    ];
    expect([...traverse(cyc, "P", "upstream").nodes].sort()).toEqual(["P", "Q"]);
  });

  it("a start node absent from the edges yields only itself", () => {
    expect([...traverse(edges, "GHOST", "upstream").nodes]).toEqual(["GHOST"]);
  });
});

describe("project filter values", () => {
  it("lists unique sorted project keys and skips nulls", () => {
    expect(projectKeys([{ projectKey: "PAY" }, { projectKey: null }, { projectKey: "OPS" }, { projectKey: "PAY" }])).toEqual([
      "OPS",
      "PAY",
    ]);
  });
});
