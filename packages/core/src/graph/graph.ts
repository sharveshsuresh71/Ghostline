import type { Priority } from "../detection/snapshot.js";

export type NodeKind = "ISSUE" | "PROJECT" | "RELEASE" | "DOCUMENT" | "COMPONENT";
export type EdgeType = "BLOCKS" | "DEPENDS_ON" | "REFERENCES" | "BELONGS_TO" | "DOCUMENTS" | "RELATED_TO";

export interface GraphNode {
  id: string;
  kind: NodeKind;
  projectId?: string;
  priority?: Priority;
  label?: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  type: EdgeType;
}

export interface TraversalEntry {
  nodeId: string;
  /** Shortest path from the start node, excluding the start node itself, in traversal order. */
  path: string[];
}

type KindPair = readonly [NodeKind, NodeKind];
const BLOCKING_KINDS: readonly NodeKind[] = ["ISSUE", "RELEASE"];
const blockingPairs = (): KindPair[] => BLOCKING_KINDS.flatMap((a) => BLOCKING_KINDS.map((b) => [a, b] as KindPair));

/** Direction rules. An edge is accepted only if its (from kind, to kind) pair is listed here. */
export const ALLOWED_EDGES: Readonly<Record<EdgeType, readonly KindPair[]>> = {
  BLOCKS: blockingPairs(),
  DEPENDS_ON: blockingPairs(),
  BELONGS_TO: [
    ["ISSUE", "PROJECT"],
    ["ISSUE", "RELEASE"],
    ["ISSUE", "ISSUE"],
    ["RELEASE", "PROJECT"],
    ["COMPONENT", "PROJECT"],
  ],
  DOCUMENTS: [
    ["DOCUMENT", "ISSUE"],
    ["DOCUMENT", "PROJECT"],
    ["DOCUMENT", "RELEASE"],
  ],
  REFERENCES: [
    ["ISSUE", "ISSUE"],
    ["ISSUE", "DOCUMENT"],
    ["DOCUMENT", "ISSUE"],
    ["DOCUMENT", "DOCUMENT"],
  ],
  RELATED_TO: [
    ["ISSUE", "ISSUE"],
    ["DOCUMENT", "DOCUMENT"],
    ["ISSUE", "DOCUMENT"],
    ["DOCUMENT", "ISSUE"],
  ],
};

const BLOCKING_EDGE_TYPES: readonly EdgeType[] = ["BLOCKS", "DEPENDS_ON"];

type Adjacency = Map<EdgeType, Set<string>>;

/**
 * Directed dependency graph. Deterministic: traversals visit neighbors in sorted id order.
 * Blocking semantics: BLOCKS(a, b) means a blocks b. DEPENDS_ON(a, b) means a depends on b (b blocks a).
 */
export class DependencyGraph {
  private readonly nodes = new Map<string, GraphNode>();
  private readonly outAdj = new Map<string, Adjacency>();
  private readonly inAdj = new Map<string, Adjacency>();
  private edges = 0;

  get nodeCount(): number {
    return this.nodes.size;
  }

  get edgeCount(): number {
    return this.edges;
  }

  addNode(node: GraphNode): void {
    if (this.nodes.has(node.id)) throw new Error(`Duplicate node id: ${node.id}`);
    this.nodes.set(node.id, node);
    this.outAdj.set(node.id, new Map());
    this.inAdj.set(node.id, new Map());
  }

  hasNode(id: string): boolean {
    return this.nodes.has(id);
  }

  getNode(id: string): GraphNode | undefined {
    return this.nodes.get(id);
  }

  /** Removes a node and every edge touching it. Returns false if the node does not exist. */
  removeNode(id: string): boolean {
    if (!this.nodes.has(id)) return false;
    for (const [type, targets] of this.outAdj.get(id) ?? []) {
      for (const to of targets) {
        this.inAdj.get(to)?.get(type)?.delete(id);
        this.edges--;
      }
    }
    for (const [type, sources] of this.inAdj.get(id) ?? []) {
      for (const from of sources) {
        this.outAdj.get(from)?.get(type)?.delete(id);
        this.edges--;
      }
    }
    this.nodes.delete(id);
    this.outAdj.delete(id);
    this.inAdj.delete(id);
    return true;
  }

  /** Adds an edge. Returns false for an exact duplicate. Throws on unknown nodes or disallowed directions. */
  addEdge(from: string, to: string, type: EdgeType): boolean {
    const a = this.nodes.get(from);
    const b = this.nodes.get(to);
    if (!a) throw new Error(`Unknown source node: ${from}`);
    if (!b) throw new Error(`Unknown target node: ${to}`);
    if (from === to) throw new Error(`Self-loops are not allowed: ${from} ${type}`);
    const allowed = ALLOWED_EDGES[type].some(([x, y]) => x === a.kind && y === b.kind);
    if (!allowed) throw new Error(`${type} is not allowed from ${a.kind} to ${b.kind}`);
    if (this.hasEdge(from, to, type)) return false;
    addTo(this.outAdj.get(from)!, type, to);
    addTo(this.inAdj.get(to)!, type, from);
    this.edges++;
    return true;
  }

  removeEdge(from: string, to: string, type: EdgeType): boolean {
    if (!this.hasEdge(from, to, type)) return false;
    this.outAdj.get(from)?.get(type)?.delete(to);
    this.inAdj.get(to)?.get(type)?.delete(from);
    this.edges--;
    return true;
  }

  hasEdge(from: string, to: string, type: EdgeType): boolean {
    return this.outAdj.get(from)?.get(type)?.has(to) ?? false;
  }

  edgeList(): GraphEdge[] {
    const list: GraphEdge[] = [];
    for (const [from, adj] of this.outAdj) {
      for (const [type, targets] of adj) for (const to of targets) list.push({ from, to, type });
    }
    return list.sort((a, b) => `${a.from}|${a.type}|${a.to}`.localeCompare(`${b.from}|${b.type}|${b.to}`));
  }

  /** Nodes that must finish before `id` can finish. */
  directBlockers(id: string): string[] {
    return sorted(union(this.inAdj.get(id)?.get("BLOCKS"), this.outAdj.get(id)?.get("DEPENDS_ON")));
  }

  /** Nodes that `id` directly blocks. */
  directBlocked(id: string): string[] {
    return sorted(union(this.outAdj.get(id)?.get("BLOCKS"), this.inAdj.get(id)?.get("DEPENDS_ON")));
  }

  /** Breadth-first traversal over blockers (what this node depends on). Shortest paths, no duplicates. */
  upstream(id: string): TraversalEntry[] {
    return this.traverse(id, (n) => this.directBlockers(n));
  }

  /** Breadth-first traversal over blocked nodes (what this node affects). Shortest paths, no duplicates. */
  downstream(id: string): TraversalEntry[] {
    return this.traverse(id, (n) => this.directBlocked(n));
  }

  private traverse(start: string, next: (id: string) => string[]): TraversalEntry[] {
    if (!this.nodes.has(start)) throw new Error(`Unknown node: ${start}`);
    const parent = new Map<string, string>([[start, start]]);
    const order: string[] = [];
    const queue: string[] = [start];
    for (let head = 0; head < queue.length; head++) {
      const current = queue[head];
      if (current === undefined) break;
      for (const neighbor of next(current)) {
        if (parent.has(neighbor)) continue;
        parent.set(neighbor, current);
        order.push(neighbor);
        queue.push(neighbor);
      }
    }
    // Paths are computed lazily from parent pointers, so large traversals stay linear.
    const pathOf = (nodeId: string): string[] => {
      const path: string[] = [];
      let cursor = nodeId;
      while (cursor !== start) {
        path.push(cursor);
        cursor = parent.get(cursor) ?? start;
      }
      return path.reverse();
    };
    return order.map((nodeId) => ({
      nodeId,
      get path(): string[] {
        return pathOf(nodeId);
      },
    }));
  }

  /**
   * Strongly connected components with more than one node, via an iterative Tarjan's algorithm.
   * Iterative so that very large chains cannot overflow the call stack.
   */
  detectCycles(): string[][] {
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const components: string[][] = [];
    let counter = 0;

    for (const root of sorted(this.nodes.keys())) {
      if (index.has(root)) continue;
      const work: { v: string; succ: string[]; i: number }[] = [];
      const open = (v: string): void => {
        index.set(v, counter);
        low.set(v, counter);
        counter++;
        stack.push(v);
        onStack.add(v);
        work.push({ v, succ: this.directBlockers(v), i: 0 });
      };
      open(root);
      while (work.length > 0) {
        const frame = work[work.length - 1];
        if (!frame) break;
        if (frame.i < frame.succ.length) {
          const w = frame.succ[frame.i++];
          if (w === undefined) continue;
          if (!index.has(w)) {
            open(w);
          } else if (onStack.has(w)) {
            low.set(frame.v, Math.min(low.get(frame.v) ?? 0, index.get(w) ?? 0));
          }
        } else {
          work.pop();
          if (low.get(frame.v) === index.get(frame.v)) {
            const component: string[] = [];
            let w: string | undefined;
            do {
              w = stack.pop();
              if (w === undefined) break;
              onStack.delete(w);
              component.push(w);
            } while (w !== frame.v);
            if (component.length > 1) components.push(component.sort());
          }
          const parent = work[work.length - 1];
          if (parent) low.set(parent.v, Math.min(low.get(parent.v) ?? 0, low.get(frame.v) ?? 0));
        }
      }
    }
    return components.sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
  }
}

function addTo(adj: Adjacency, type: EdgeType, id: string): void {
  const set = adj.get(type) ?? new Set<string>();
  set.add(id);
  adj.set(type, set);
}

function union(a: Set<string> | undefined, b: Set<string> | undefined): Set<string> {
  const out = new Set<string>(a ?? []);
  for (const x of b ?? []) out.add(x);
  return out;
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

export const BLOCKING_EDGES: readonly EdgeType[] = BLOCKING_EDGE_TYPES;
