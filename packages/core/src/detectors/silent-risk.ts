import type { Candidate, CandidateEvidence, EvidenceLocation } from "../detection/candidates.js";
import { textEvidence } from "../detection/candidates.js";
import type { DetectionConfig } from "../detection/config.js";
import type { IssueLinkRecord, IssueRecord, SourceSnapshot } from "../detection/snapshot.js";

export type SilentRiskRule = "SR-001" | "SR-002" | "SR-003";

/** Initial phrase dictionary. A phrase match is a candidate until its rule verifies it. */
export const SILENT_RISK_PHRASES: ReadonlyArray<{ phrase: string; rule: SilentRiskRule; confidence: "LOW" | "MEDIUM" }> = [
  { phrase: "blocked on", rule: "SR-001", confidence: "MEDIUM" },
  { phrase: "waiting for", rule: "SR-001", confidence: "MEDIUM" },
  { phrase: "vendor delay", rule: "SR-001", confidence: "MEDIUM" },
  { phrase: "unresolved", rule: "SR-001", confidence: "MEDIUM" },
  { phrase: "not sure", rule: "SR-001", confidence: "LOW" },
  { phrase: "security concern", rule: "SR-002", confidence: "MEDIUM" },
  { phrase: "data loss", rule: "SR-002", confidence: "MEDIUM" },
  { phrase: "workaround", rule: "SR-003", confidence: "MEDIUM" },
  { phrase: "temporary fix", rule: "SR-003", confidence: "MEDIUM" },
];

/** Negation within the same sentence, immediately before the phrase. */
const NEGATION = /\b(not|no|never|without|cannot|can't|isn't|aren't|wasn't|weren't|don't|doesn't|none)\b/i;
/** Resolved-status context anywhere in the sentence negates the whole sentence. */
const RESOLVED = /\b(resolved|fixed|closed|completed|mitigated|no longer)\b/i;
const NEGATION_WINDOW = 40;

export interface Span {
  /** Trimmed text, exactly as it appears in the source at [start, end). */
  text: string;
  start: number;
  end: number;
}

/** Sentence spans with absolute offsets into the original text. Nothing is rewritten. */
export function sentenceSpans(text: string): Span[] {
  const spans: Span[] = [];
  const push = (from: number, to: number): void => {
    const raw = text.slice(from, to);
    const trimmed = raw.trim();
    if (trimmed.length === 0) return;
    const start = from + (raw.length - raw.trimStart().length);
    spans.push({ text: trimmed, start, end: start + trimmed.length });
  };
  const boundary = /(?<=[.!?])\s+|\n+/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = boundary.exec(text)) !== null) {
    push(last, m.index);
    last = m.index + m[0].length;
  }
  push(last, text.length);
  return spans;
}

export interface PhraseHit {
  rule: SilentRiskRule;
  phrase: string;
  confidence: "LOW" | "MEDIUM";
  /** Offsets of the containing sentence in the original text. */
  start: number;
  end: number;
}

/** Phrase hits in one text, with negation and resolved context already applied. */
export function matchPhrases(text: string): PhraseHit[] {
  const hits: PhraseHit[] = [];
  for (const span of sentenceSpans(text)) {
    if (RESOLVED.test(span.text)) continue;
    for (const { phrase, rule, confidence } of SILENT_RISK_PHRASES) {
      const pattern = new RegExp(`\\b${phrase.replace(/ /g, "\\s+")}\\b`, "i");
      const match = pattern.exec(span.text);
      if (!match) continue;
      const before = span.text.slice(Math.max(0, match.index - NEGATION_WINDOW), match.index);
      if (NEGATION.test(before)) continue;
      hits.push({ rule, phrase, confidence, start: span.start, end: span.end });
    }
  }
  return hits;
}

interface Source {
  sourceType: "JIRA_ISSUE" | "JIRA_COMMENT";
  sourceId: string;
  text: string;
  field: EvidenceLocation["field"];
  updatedAt: Date;
  sourceUrl?: string;
}

/** SR-001, SR-002, SR-003. One finding per issue per rule. Evidence cites exact sentence spans. */
export function detectSilentRisks(s: SourceSnapshot, cfg: DetectionConfig): Candidate[] {
  const issueById = new Map(s.issues.map((i) => [i.id, i] as const));
  const linksOf = new Map<string, IssueLinkRecord[]>();
  for (const link of [...s.links].sort((a, b) => a.id.localeCompare(b.id))) {
    for (const id of [link.sourceIssueId, link.targetIssueId]) {
      const list = linksOf.get(id) ?? [];
      list.push(link);
      linksOf.set(id, list);
    }
  }
  const otherEnd = (link: IssueLinkRecord, id: string): IssueRecord | undefined =>
    issueById.get(link.sourceIssueId === id ? link.targetIssueId : link.sourceIssueId);
  const hasLabel = (issue: IssueRecord, labels: readonly string[]): boolean => issue.labels.some((l) => labels.includes(l));

  const out: Candidate[] = [];
  const issues = [...s.issues].sort((a, b) => a.id.localeCompare(b.id));
  const comments = [...s.comments].sort((a, b) => a.id.localeCompare(b.id));

  for (const issue of issues) {
    if (issue.statusCategory === "DONE") continue; // resolved-status context

    const sources: Source[] = [
      ...(issue.description !== undefined
        ? [
            {
              sourceType: "JIRA_ISSUE" as const,
              sourceId: issue.id,
              text: issue.description,
              field: "description" as const,
              updatedAt: issue.updatedAt,
              ...(issue.sourceUrl !== undefined ? { sourceUrl: issue.sourceUrl } : {}),
            },
          ]
        : []),
      ...comments
        .filter((c) => c.issueId === issue.id)
        .map((c) => ({
          sourceType: "JIRA_COMMENT" as const,
          sourceId: c.id,
          text: c.body,
          field: "comment" as const,
          updatedAt: c.updatedAt,
          ...(c.sourceUrl !== undefined ? { sourceUrl: c.sourceUrl } : {}),
        })),
    ];

    const byRule = new Map<SilentRiskRule, { phrases: PhraseHit[]; evidence: CandidateEvidence[]; seen: Set<string> }>();
    for (const source of sources) {
      for (const hit of matchPhrases(source.text)) {
        const bucket = byRule.get(hit.rule) ?? { phrases: [], evidence: [], seen: new Set<string>() };
        bucket.phrases.push(hit);
        const key = `${source.sourceId}@${hit.start}-${hit.end}`;
        if (!bucket.seen.has(key)) {
          bucket.seen.add(key);
          bucket.evidence.push(
            textEvidence({
              sourceType: source.sourceType,
              sourceId: source.sourceId,
              text: source.text,
              field: source.field,
              start: hit.start,
              end: hit.end,
              sourceUpdatedAt: source.updatedAt,
              ...(source.sourceUrl !== undefined ? { sourceUrl: source.sourceUrl } : {}),
            }),
          );
        }
        byRule.set(hit.rule, bucket);
      }
    }

    const issueLinks = linksOf.get(issue.id) ?? [];
    for (const [rule, bucket] of [...byRule].sort(([a], [b]) => a.localeCompare(b))) {
      // An existing blocker, risk or follow-up suppresses the finding (no duplicate risk).
      let tracked: string | null = null;
      if (rule === "SR-001") {
        if (issueLinks.some((l) => l.linkType === "BLOCKS" || l.linkType === "DEPENDS_ON")) tracked = "a blocker link";
        else if (hasLabel(issue, cfg.trackedRiskLabels)) tracked = "a risk or blocker label";
      } else if (rule === "SR-002") {
        if (hasLabel(issue, cfg.trackedRiskLabels)) tracked = "a risk or blocker label";
        else if (issueLinks.some((l) => otherEnd(l, issue.id)?.issueType === cfg.trackedRiskIssueType)) tracked = "a linked risk issue";
      } else if (rule === "SR-003") {
        if (issueLinks.length > 0) tracked = "a linked follow-up issue";
        else if (hasLabel(issue, [cfg.followUpLabel])) tracked = "a follow-up label";
      }
      if (tracked !== null) continue;

      const phrases = [...new Set(bucket.phrases.map((h) => `"${h.phrase}"`))].sort();
      const confidence = bucket.phrases.every((h) => h.confidence === "LOW") ? "LOW" : "MEDIUM";
      const severity = rule === "SR-002" ? "HIGH" : "MEDIUM";
      const gap = rule === "SR-001" ? "a blocker or risk link" : rule === "SR-002" ? "a tracked risk" : "a linked follow-up";
      out.push({
        ruleId: rule,
        detectorType: "SILENT_RISK",
        severity,
        confidence,
        subjectParts: [issue.id],
        summary: `${issue.key} mentions ${phrases.join(", ")} without ${gap}`,
        explanation:
          `Text in ${issue.key} matched risk phrase(s) ${phrases.join(", ")}. Each cited sentence is quoted exactly from the source field. ` +
          `No ${gap} was found among records visible to the current user. The phrase is a candidate until a person reviews it.`,
        evidence: bucket.evidence.slice(0, 10),
      });
    }
  }
  return out;
}
