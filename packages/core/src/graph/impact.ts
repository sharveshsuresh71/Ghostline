import type { Priority } from "../detection/snapshot.js";
import type { DependencyGraph, GraphNode } from "./graph.js";

export interface ImpactWeights {
  downstream: number;
  projects: number;
  releases: number;
  priority: number;
}

/** Transparent starting weights. Configurable. They must sum to 1. */
export const DEFAULT_IMPACT_WEIGHTS: ImpactWeights = { downstream: 0.35, projects: 0.25, releases: 0.2, priority: 0.2 };

/** Saturation points: a count at or above the value contributes its full weight. */
const SATURATION = { downstream: 10, projects: 5, releases: 3 } as const;

const PRIORITY_VALUE: Record<Priority, number> = {
  HIGHEST: 1,
  HIGH: 0.75,
  MEDIUM: 0.5,
  LOW: 0.25,
  LOWEST: 0.1,
  UNKNOWN: 0,
};

export interface ImpactReport {
  nodeId: string;
  /** Prioritization score, 0-100. Not a probability of failure. */
  score: number;
  components: {
    downstreamCount: number;
    affectedProjectCount: number;
    affectedReleaseCount: number;
    maxAffectedPriority: Priority | null;
    normalized: { downstream: number; projects: number; releases: number; priority: number };
  };
  affectedIssues: string[];
  affectedProjects: string[];
  affectedReleases: string[];
  /** Shortest explainable paths to affected releases and issues, capped and sorted. */
  paths: string[][];
  explanation: string;
}

const MAX_PATHS = 50;

/** Explainable, deterministic prioritization. Never a statistically validated failure probability. */
export function analyzeImpact(graph: DependencyGraph, nodeId: string, weights: ImpactWeights = DEFAULT_IMPACT_WEIGHTS): ImpactReport {
  const total = weights.downstream + weights.projects + weights.releases + weights.priority;
  if (Math.abs(total - 1) > 1e-9) throw new Error(`Impact weights must sum to 1, got ${total}`);

  const reached = graph.downstream(nodeId);
  const nodes = reached.map((r) => ({ entry: r, node: graph.getNode(r.nodeId) as GraphNode }));
  const issues = nodes.filter((n) => n.node.kind === "ISSUE");
  const releases = nodes.filter((n) => n.node.kind === "RELEASE");
  const projects = new Set(issues.map((n) => n.node.projectId).filter((p): p is string => p !== undefined));

  let maxPriority: Priority | null = null;
  let maxValue = 0;
  for (const { node } of issues) {
    const value = node.priority !== undefined ? PRIORITY_VALUE[node.priority] : 0;
    if (node.priority !== undefined && value > maxValue) {
      maxValue = value;
      maxPriority = node.priority;
    }
  }

  const normalized = {
    downstream: Math.min(reached.length / SATURATION.downstream, 1),
    projects: Math.min(projects.size / SATURATION.projects, 1),
    releases: Math.min(releases.length / SATURATION.releases, 1),
    priority: maxValue,
  };
  const raw =
    weights.downstream * normalized.downstream +
    weights.projects * normalized.projects +
    weights.releases * normalized.releases +
    weights.priority * normalized.priority;
  const score = Math.max(0, Math.min(100, Math.round(raw * 100)));

  const paths = [...issues, ...releases].slice(0, MAX_PATHS).map((n) => [nodeId, ...n.entry.path]);
  const explanation =
    `Impact ${score}/100 for ${nodeId}: ${reached.length} downstream node(s), ` +
    `${projects.size} affected project(s), ${releases.length} affected release(s)` +
    (maxPriority ? `, highest affected issue priority ${maxPriority}` : "") +
    ". This is a prioritization score built from transparent features, not a statistically validated probability of failure.";

  return {
    nodeId,
    score,
    components: {
      downstreamCount: reached.length,
      affectedProjectCount: projects.size,
      affectedReleaseCount: releases.length,
      maxAffectedPriority: maxPriority,
      normalized,
    },
    affectedIssues: issues.map((n) => n.entry.nodeId),
    affectedProjects: [...projects].sort(),
    affectedReleases: releases.map((n) => n.entry.nodeId),
    paths,
    explanation,
  };
}
