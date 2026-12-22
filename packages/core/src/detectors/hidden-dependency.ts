import type { Candidate } from "../detection/candidates.js";
import { commentEvidence, issueEvidence, linkEvidence, projectKeyOf } from "../detection/candidates.js";
import type { DetectionConfig } from "../detection/config.js";
import { extractIssueKeys } from "../detection/refs.js";
import type { IssueLinkRecord, IssueRecord, SourceSnapshot } from "../detection/snapshot.js";

/** An explicit blocker relationship, normalized so that `blocker` must finish before `blocked`. */
export interface BlockerEdge {
  blocker: IssueRecord;
  blocked: IssueRecord;
  link: IssueLinkRecord;
}

const sortById = <T extends { id: string }>(xs: readonly T[]): T[] => [...xs].sort((a, b) => a.id.localeCompare(b.id));

/**
 * Normalizes explicit links to blocker edges. DEPENDS_ON(a, b) means b blocks a.
 * RELATES_TO is not a blocking relationship and is ignored. Duplicate pairs are collapsed.
 */
export function normalizeBlockerEdges(snapshot: SourceSnapshot): BlockerEdge[] {
  const byId = new Map(snapshot.issues.map((i) => [i.id, i] as const));
  const seen = new Set<string>();
  const edges: BlockerEdge[] = [];
  for (const link of [...snapshot.links].sort((a, b) => a.id.localeCompare(b.id))) {
    if (link.linkType === "RELATES_TO") continue;
    const source = byId.get(link.sourceIssueId);
    const target = byId.get(link.targetIssueId);
    if (!source || !target || source.id === target.id) continue;
    const [blocker, blocked] = link.linkType === "BLOCKS" ? [source, target] : [target, source];
    const pair = `${blocker.id}>${blocked.id}`;
    if (seen.has(pair)) continue;
    seen.add(pair);
    edges.push({ blocker, blocked, link });
  }
  return edges;
}

interface Chain {
  nodes: IssueRecord[];
  edges: BlockerEdge[];
}

function crossesProject(chain: Chain): boolean {
  return chain.edges.some((e) => e.blocker.projectId !== e.blocked.projectId);
}

/** Breadth-first search for the shortest qualifying chain upward from root. Cycle-safe. */
function findCrossProjectChain(
  root: IssueRecord,
  blockersOf: ReadonlyMap<string, readonly BlockerEdge[]>,
  maxDepth: number,
): Chain | undefined {
  const queue: Chain[] = [{ nodes: [root], edges: [] }];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (!current) break;
    const last = current.nodes[current.nodes.length - 1];
    if (!last) continue;
    for (const edge of blockersOf.get(last.id) ?? []) {
      const blocker = edge.blocker;
      if (blocker.statusCategory === "DONE") continue; // a completed link ends the chain
      if (current.nodes.some((n) => n.id === blocker.id)) continue; // cycle guard
      const next: Chain = { nodes: [...current.nodes, blocker], edges: [...current.edges, edge] };
      if (next.edges.length >= 2 && crossesProject(next)) return next;
      if (next.edges.length < maxDepth) queue.push(next);
    }
  }
  return undefined;
}

/** HD-001, HD-002, HD-003. Text mentions are never treated as blocking relationships. */
export function detectHiddenDependencies(snapshot: SourceSnapshot, cfg: DetectionConfig): Candidate[] {
  const issues = sortById(snapshot.issues);
  const keyById = new Map(issues.map((i) => [i.id, i.key] as const));
  const edges = normalizeBlockerEdges(snapshot);
  const out: Candidate[] = [];

  // HD-001: explicit cross-project blocker that is still unfinished.
  for (const e of edges) {
    if (e.blocker.projectId === e.blocked.projectId) continue;
    if (e.blocker.statusCategory === "DONE" || e.blocked.statusCategory === "DONE") continue;
    const highPriority = e.blocked.priority === "HIGH" || e.blocked.priority === "HIGHEST";
    out.push({
      ruleId: "HD-001",
      detectorType: "HIDDEN_DEPENDENCY",
      severity: highPriority ? "HIGH" : "MEDIUM",
      confidence: "HIGH",
      subjectParts: [e.blocker.id, e.blocked.id],
      summary: `${e.blocked.key} is blocked by unfinished cross-project issue ${e.blocker.key}`,
      explanation:
        `Explicit Jira "${e.link.linkType}" link: ${e.blocker.key} (project ${projectKeyOf(e.blocker.key)}, ` +
        `status "${e.blocker.status}") must finish before ${e.blocked.key} (project ${projectKeyOf(e.blocked.key)}, ` +
        `status "${e.blocked.status}") can proceed. This is an explicit link, not a text mention.`,
      evidence: [
        linkEvidence(e.link, keyById.get(e.link.sourceIssueId) ?? "", keyById.get(e.link.targetIssueId) ?? ""),
        issueEvidence(e.blocker),
        issueEvidence(e.blocked),
      ],
      relationshipValidated: true,
    });
  }

  // HD-002: text references a known project's issue key that is absent from the visible snapshot.
  // Keys the user cannot see are skipped so their existence is not disclosed.
  const projectKeys = new Set(snapshot.projects.map((p) => p.key));
  const existingKeys = new Set(issues.map((i) => i.key));
  const restricted = new Set(snapshot.restrictedIssueKeys);
  const comments = [...snapshot.comments].sort((a, b) => a.id.localeCompare(b.id));
  for (const issue of issues) {
    const sources = [
      ...(issue.description !== undefined ? [{ text: issue.description, evidence: issueEvidence(issue) }] : []),
      ...comments.filter((c) => c.issueId === issue.id).map((c) => ({ text: c.body, evidence: commentEvidence(c, issue.key) })),
    ];
    for (const source of sources) {
      for (const referenced of extractIssueKeys(source.text, projectKeys)) {
        if (referenced === issue.key) continue;
        if (existingKeys.has(referenced) || restricted.has(referenced)) continue;
        out.push({
          ruleId: "HD-002",
          detectorType: "HIDDEN_DEPENDENCY",
          severity: "LOW",
          confidence: "LOW",
          subjectParts: [issue.id, referenced],
          summary: `${issue.key} references ${referenced}, which is not in the visible snapshot`,
          explanation:
            `${issue.key} mentions ${referenced} in its ${source.evidence.sourceType === "JIRA_COMMENT" ? "comment" : "description"}. ` +
            `No visible issue with that key exists. The reference may be stale, mistyped, or the issue may be deleted. ` +
            "A text mention is not a confirmed dependency.",
          evidence: [source.evidence],
        });
      }
    }
  }

  // HD-003: chain of two or more unfinished explicit blockers crossing a project boundary.
  const blockersOf = new Map<string, BlockerEdge[]>();
  for (const e of edges) {
    const list = blockersOf.get(e.blocked.id) ?? [];
    list.push(e);
    blockersOf.set(e.blocked.id, list);
  }
  for (const list of blockersOf.values()) list.sort((a, b) => a.blocker.id.localeCompare(b.blocker.id));
  for (const root of issues) {
    if (root.statusCategory === "DONE") continue;
    const chain = findCrossProjectChain(root, blockersOf, cfg.maxChainDepth);
    if (!chain) continue;
    const linkEvidences = chain.edges.map((e) =>
      linkEvidence(e.link, keyById.get(e.link.sourceIssueId) ?? "", keyById.get(e.link.targetIssueId) ?? ""),
    );
    out.push({
      ruleId: "HD-003",
      detectorType: "HIDDEN_DEPENDENCY",
      severity: "HIGH",
      confidence: "HIGH",
      subjectParts: [root.id],
      summary: `${root.key} is at the end of a ${chain.edges.length}-link cross-project blocker chain`,
      explanation:
        `${root.key} is waiting on: ${chain.nodes
          .slice(1)
          .map((n) => `${n.key} ("${n.status}")`)
          .join(", ")} ` +
        `through explicit blocker links (${chain.nodes.map((n) => n.key).join(" <- ")}). ` +
        "Every issue in the chain is unfinished, and at least one link crosses a project boundary.",
      evidence: [...chain.nodes.map(issueEvidence), ...linkEvidences],
      relationshipValidated: true,
    });
  }

  return out;
}
