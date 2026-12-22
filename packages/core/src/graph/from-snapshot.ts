import { filterVisible } from "../detection/pipeline.js";
import type { SourceSnapshot } from "../detection/snapshot.js";
import { DependencyGraph, type NodeKind } from "./graph.js";

export interface GraphBuildOptions {
  /** Issue type treated as a release node. */
  releaseIssueType?: string;
}

/**
 * Builds the dependency graph from verified, visible source data only.
 * Edges come from explicit links, parent relations and document links. Nothing is inferred from text.
 */
export function graphFromSnapshot(snapshot: SourceSnapshot, options: GraphBuildOptions = {}): DependencyGraph {
  const releaseType = options.releaseIssueType ?? "Release";
  const { visible } = filterVisible(snapshot);
  const graph = new DependencyGraph();

  for (const project of visible.projects) {
    graph.addNode({ id: project.id, kind: "PROJECT", label: project.key });
  }
  for (const issue of visible.issues) {
    const kind: NodeKind = issue.issueType === releaseType ? "RELEASE" : "ISSUE";
    graph.addNode({ id: issue.id, kind, projectId: issue.projectId, priority: issue.priority, label: issue.key });
  }
  for (const issue of visible.issues) {
    if (graph.hasNode(issue.projectId)) graph.addEdge(issue.id, issue.projectId, "BELONGS_TO");
    if (issue.parentId !== undefined && graph.hasNode(issue.parentId) && issue.parentId !== issue.id) {
      graph.addEdge(issue.id, issue.parentId, "BELONGS_TO");
    }
  }
  for (const doc of visible.documents) {
    graph.addNode({ id: doc.id, kind: "DOCUMENT", label: doc.title });
    for (const issueId of doc.linkedIssueIds) {
      if (graph.hasNode(issueId)) graph.addEdge(doc.id, issueId, "DOCUMENTS");
    }
  }
  for (const link of visible.links) {
    if (link.linkType === "RELATES_TO") continue;
    if (!graph.hasNode(link.sourceIssueId) || !graph.hasNode(link.targetIssueId)) continue;
    if (link.sourceIssueId === link.targetIssueId) continue;
    graph.addEdge(link.sourceIssueId, link.targetIssueId, link.linkType);
  }
  return graph;
}
