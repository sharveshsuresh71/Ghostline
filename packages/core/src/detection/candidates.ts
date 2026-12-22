import type { DetectorType, EvidenceSourceType, Severity } from "../types/models.js";
import type { CommentRecord, DocumentRecord, IssueLinkRecord, IssueRecord } from "./snapshot.js";

export interface EvidenceLocation {
  field: "summary" | "title" | "description" | "comment";
  start: number;
  end: number;
}

export interface CandidateEvidence {
  sourceType: EvidenceSourceType;
  sourceId: string;
  sourceUrl?: string;
  excerpt: string;
  sourceUpdatedAt: Date;
  location?: EvidenceLocation;
  truncated?: boolean;
}

/** A detector's unverified claim. The pipeline validates it before it becomes a finding. */
export interface Candidate {
  ruleId: string;
  detectorType: DetectorType;
  severity: Severity;
  confidence: "LOW" | "MEDIUM" | "HIGH";
  /** Identity parts; combined with ruleId to form a deterministic finding id. */
  subjectParts: string[];
  summary: string;
  explanation: string;
  evidence: CandidateEvidence[];
  /** Set for relationship-based findings; false causes rejection. */
  relationshipValidated?: boolean;
}

const MAX_LABEL = 500;
const MAX_EXCERPT = 2000;
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Derived label for an issue. This is a summary of the record, not quoted source text. */
export function issueEvidence(issue: IssueRecord): CandidateEvidence {
  return {
    sourceType: "JIRA_ISSUE",
    sourceId: issue.id,
    ...(issue.sourceUrl !== undefined ? { sourceUrl: issue.sourceUrl } : {}),
    excerpt: clip(`${issue.key} [${issue.status}] ${issue.summary}`, MAX_LABEL),
    sourceUpdatedAt: issue.updatedAt,
  };
}

export function commentEvidence(comment: CommentRecord, issueKey: string): CandidateEvidence {
  return {
    sourceType: "JIRA_COMMENT",
    sourceId: comment.id,
    ...(comment.sourceUrl !== undefined ? { sourceUrl: comment.sourceUrl } : {}),
    excerpt: clip(`Comment on ${issueKey}`, MAX_LABEL),
    sourceUpdatedAt: comment.updatedAt,
  };
}

export function linkEvidence(link: IssueLinkRecord, sourceKey: string, targetKey: string): CandidateEvidence {
  return {
    sourceType: "JIRA_LINK",
    sourceId: link.id,
    excerpt: clip(`${link.linkType}: ${sourceKey} -> ${targetKey}`, MAX_LABEL),
    sourceUpdatedAt: link.updatedAt,
  };
}

export function docEvidence(doc: DocumentRecord): CandidateEvidence {
  return {
    sourceType: "CONFLUENCE_PAGE",
    sourceId: doc.id,
    ...(doc.sourceUrl !== undefined ? { sourceUrl: doc.sourceUrl } : {}),
    excerpt: clip(`${doc.title} [status: ${doc.status ?? "not exposed"}]`, MAX_LABEL),
    sourceUpdatedAt: doc.updatedAt,
  };
}

/** Jira-style project key of an issue, derived from its issue key, e.g. "REL-12" -> "REL". */
export function projectKeyOf(issueKey: string): string {
  return issueKey.slice(0, issueKey.lastIndexOf("-"));
}

export interface TextEvidenceInput {
  sourceType: "JIRA_ISSUE" | "JIRA_COMMENT" | "CONFLUENCE_PAGE";
  sourceId: string;
  /** Full text of the source field, exactly as retrieved. */
  text: string;
  field: EvidenceLocation["field"];
  /** Span of the cited text inside `text`. */
  start: number;
  end: number;
  sourceUpdatedAt: Date;
  sourceUrl?: string;
}

/**
 * Evidence that cites an exact span of source text. The excerpt is a verbatim substring of the
 * source field. Only if it exceeds the evidence size limit is it cut, and then `truncated` is set.
 */
export function textEvidence(input: TextEvidenceInput): CandidateEvidence {
  if (input.start < 0 || input.end > input.text.length || input.end < input.start) {
    throw new Error(`Evidence span ${input.start}-${input.end} is outside source text of length ${input.text.length}`);
  }
  const span = input.text.slice(input.start, input.end);
  const truncated = span.length > MAX_EXCERPT;
  return {
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    ...(input.sourceUrl !== undefined ? { sourceUrl: input.sourceUrl } : {}),
    excerpt: truncated ? span.slice(0, MAX_EXCERPT) : span,
    sourceUpdatedAt: input.sourceUpdatedAt,
    location: { field: input.field, start: input.start, end: input.end },
    ...(truncated ? { truncated: true } : {}),
  };
}
