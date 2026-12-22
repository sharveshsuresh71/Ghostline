import { describe, it, expect } from "vitest";
import { graphFromSnapshot, analyzeImpact } from "../../src/index.js";
import { doc, issue, link, snapshot } from "../fixtures/builders.js";

describe("graphFromSnapshot", () => {
  it("builds verified edges only, and excludes withheld records", () => {
    const x = issue({ id: "x", key: "REL-1", projectId: "p-rel" });
    const y = issue({ id: "y", key: "OPS-2", projectId: "p-ops" });
    const hidden = issue({ id: "h", key: "SEC-9", projectId: "p-sec" });
    const g = graphFromSnapshot(
      snapshot({
        issues: [x, y, hidden],
        links: [
          link({ id: "l1", linkType: "BLOCKS", sourceIssueId: "y", targetIssueId: "x" }),
          link({ id: "l2", linkType: "BLOCKS", sourceIssueId: "h", targetIssueId: "x" }),
        ],
        documents: [doc({ id: "d", title: "Runbook", linkedIssueIds: ["x"] })],
        access: { h: { accessible: false } },
      }),
    );
    expect(g.hasNode("h")).toBe(false);
    expect(g.hasEdge("y", "x", "BLOCKS")).toBe(true);
    expect(g.hasEdge("d", "x", "DOCUMENTS")).toBe(true);
    expect(g.hasEdge("x", "p-rel", "BELONGS_TO")).toBe(true);
    expect(analyzeImpact(g, "y").affectedIssues).toEqual(["x"]);
  });

  it("treats a Release-typed issue as a release node", () => {
    const rel = issue({ id: "r", key: "REL-10", projectId: "p-rel", issueType: "Release" });
    const dep = issue({ id: "d1", key: "OPS-4", projectId: "p-ops" });
    const g = graphFromSnapshot(
      snapshot({
        issues: [rel, dep],
        links: [link({ id: "l", linkType: "BLOCKS", sourceIssueId: "d1", targetIssueId: "r" })],
      }),
    );
    expect(g.getNode("r")?.kind).toBe("RELEASE");
    expect(analyzeImpact(g, "d1").affectedReleases).toEqual(["r"]);
  });

  it("does not infer edges from text mentions", () => {
    const a = issue({ id: "a", key: "REL-1", projectId: "p-rel", description: "Blocked by OPS-2" });
    const b = issue({ id: "b", key: "OPS-2", projectId: "p-ops" });
    const g = graphFromSnapshot(snapshot({ issues: [a, b] }));
    expect(g.hasEdge("b", "a", "BLOCKS")).toBe(false);
    expect(g.edgeCount).toBe(2); // only the two BELONGS_TO project edges
  });
});
