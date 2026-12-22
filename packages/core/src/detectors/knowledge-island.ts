import type { Candidate } from "../detection/candidates.js";
import { docEvidence, issueEvidence } from "../detection/candidates.js";
import type { DetectionConfig } from "../detection/config.js";
import type { IssueRecord, SourceSnapshot } from "../detection/snapshot.js";

interface Attributed {
  actorId: string;
  at: Date;
}

interface Bucket {
  events: Attributed[];
  /** Events in the window whose author could not be attributed. Excluded from measurements. */
  unattributed: number;
}

const sortById = <T extends { id: string }>(xs: readonly T[]): T[] => [...xs].sort((a, b) => a.id.localeCompare(b.id));

function tally(events: readonly Attributed[]): { total: number; top: number; share: number; distinct: number } {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.actorId, (counts.get(e.actorId) ?? 0) + 1);
  const total = events.length;
  const top = Math.max(0, ...counts.values());
  return { total, top, share: total === 0 ? 0 : top / total, distinct: counts.size };
}

/**
 * KI-001, KI-002, KI-003. Contributor measurements use only visible, attributable events
 * inside the configured window. Output phrases these as coverage warnings, never as judgments of people.
 */
export function detectKnowledgeIslands(s: SourceSnapshot, cfg: DetectionConfig): Candidate[] {
  const issues = sortById(s.issues);
  const documents = sortById(s.documents);
  const issueIds = new Set(issues.map((i) => i.id));
  const docIds = new Set(documents.map((d) => d.id));
  const since = s.now.getTime() - cfg.activityWindowMs;
  const issueBuckets = new Map<string, Bucket>();
  const docBuckets = new Map<string, Bucket>();

  const record = (map: Map<string, Bucket>, targetId: string, actorId: string | undefined, at: Date): void => {
    const t = at.getTime();
    if (t > s.now.getTime() || t < since) return;
    let bucket = map.get(targetId);
    if (!bucket) {
      bucket = { events: [], unattributed: 0 };
      map.set(targetId, bucket);
    }
    if (actorId === undefined) bucket.unattributed++;
    else bucket.events.push({ actorId, at });
  };
  for (const c of s.comments) record(issueBuckets, c.issueId, c.authorId, c.updatedAt);
  for (const a of s.activity) {
    if (a.kind === "COMMENT") continue; // comments are measured once, from the comment records
    if (issueIds.has(a.targetId)) record(issueBuckets, a.targetId, a.actorId, a.at);
    else if (docIds.has(a.targetId)) record(docBuckets, a.targetId, a.actorId, a.at);
  }

  const out: Candidate[] = [];
  const days = Math.round(cfg.activityWindowMs / 86_400_000);

  // KI-001: a configured critical component whose attributable activity is concentrated in one contributor.
  for (const component of [...cfg.criticalComponents].sort()) {
    const members = issues.filter((i) => (i.components ?? []).includes(component));
    if (members.length === 0) continue;
    const events = members.flatMap((i) => issueBuckets.get(i.id)?.events ?? []);
    const unattributed = members.reduce((n, i) => n + (issueBuckets.get(i.id)?.unattributed ?? 0), 0);
    const t = tally(events);
    if (t.total < cfg.minContributionEvents) continue;
    if (t.share < cfg.concentrationThreshold) continue;
    const contributing = members.filter((i) => (issueBuckets.get(i.id)?.events.length ?? 0) > 0);
    const pct = Math.round(t.share * 100);
    out.push({
      ruleId: "KI-001",
      detectorType: "KNOWLEDGE_ISLAND",
      severity: "HIGH",
      confidence: "MEDIUM",
      subjectParts: [component],
      summary: `Critical component "${component}" has ${pct}% of observed contributions from one contributor`,
      explanation:
        `Measured over ${t.total} attributable comment and edit/transition event(s) on ${members.length} issue(s) ` +
        `in component "${component}" during the last ${days} day(s), limited to records visible to the current user. ` +
        `${unattributed} event(s) without an attributable author were excluded. ${t.distinct} distinct contributor(s) observed. ` +
        "This is a coverage warning about knowledge concentration, not a judgment about any person's performance or availability.",
      evidence: contributing.map(issueEvidence),
    });
  }

  // KI-002: a document with enough attributable edits but very few distinct contributors.
  for (const doc of documents) {
    const bucket = docBuckets.get(doc.id);
    if (!bucket) continue;
    const t = tally(bucket.events);
    if (t.total < cfg.minDocumentEvents) continue;
    if (t.distinct >= cfg.minDocumentContributors) continue;
    out.push({
      ruleId: "KI-002",
      detectorType: "KNOWLEDGE_ISLAND",
      severity: "MEDIUM",
      confidence: "MEDIUM",
      subjectParts: [doc.id],
      summary: `Document "${doc.title}" has ${t.distinct} observed contributor(s) across ${t.total} edit(s)`,
      explanation:
        `Measured over ${t.total} attributable edit/transition event(s) in the last ${days} day(s) visible to the current user. ` +
        `${bucket.unattributed} event(s) without an attributable author were excluded. Documentation with a single observed ` +
        "maintainer is a coverage warning, not a judgment about any person.",
      evidence: [docEvidence(doc)],
    });
  }

  // KI-003: a critical open issue whose retrieved assignee field is empty.
  for (const issue of issues) {
    if (issue.statusCategory === "DONE") continue;
    // undefined means the assignee field was not retrieved, so ownership is unknown rather than absent.
    if (issue.assigneeId !== null) continue;
    const critical = cfg.criticalPriorities.includes(issue.priority) || issue.labels.includes(cfg.criticalLabel);
    if (!critical) continue;
    out.push({
      ruleId: "KI-003",
      detectorType: "KNOWLEDGE_ISLAND",
      severity: "HIGH",
      confidence: "HIGH",
      subjectParts: [issue.id],
      summary: `${issue.key} is critical (${issue.priority}) with no assignee recorded`,
      explanation:
        `${issue.key} is open, its priority is ${issue.priority}, and the retrieved assignee field is empty. ` +
        "This is an ownership coverage gap. It does not mean any person is unavailable.",
      evidence: [issueEvidence(issue)],
    });
  }
  return out;
}

export type { IssueRecord };
