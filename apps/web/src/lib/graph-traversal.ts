/**
 * Client-side traversal over the edges returned by /api/graph. Edge semantics match the server:
 * a BLOCKS edge (source, target) means source blocks target. Upstream of X = what must finish before X.
 * Downstream of X = what X blocks. Traversal is breadth-first with cycle protection.
 */
export interface GraphEdgeLike {
  id: string;
  source: string;
  target: string;
  type: string;
}

export interface Reach {
  nodes: Set<string>;
  edges: Set<string>;
}

export function traverse(edges: readonly GraphEdgeLike[], start: string, direction: "upstream" | "downstream"): Reach {
  const nodes = new Set<string>([start]);
  const used = new Set<string>();
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (current === undefined) break;
    for (const e of edges) {
      if (e.type !== "BLOCKS") continue;
      const next = direction === "upstream" ? (e.target === current ? e.source : undefined) : e.source === current ? e.target : undefined;
      if (next === undefined) continue;
      used.add(e.id);
      if (nodes.has(next)) continue;
      nodes.add(next);
      queue.push(next);
    }
  }
  return { nodes, edges: used };
}

/** Builds a sorted, de-duplicated list of unique project keys for the filter control. */
export function projectKeys(nodes: readonly { projectKey: string | null }[]): string[] {
  return [...new Set(nodes.map((n) => n.projectKey).filter((k): k is string => k !== null))].sort();
}
