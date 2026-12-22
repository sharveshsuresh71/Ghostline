import { type RuleRegistry } from "../rules/registry.js";
import { createDefaultRuleRegistry } from "../rules/default-rules.js";
import { detectRealityGaps } from "../detectors/reality-gap.js";
import { detectHiddenDependencies } from "../detectors/hidden-dependency.js";
import { detectKnowledgeIslands } from "../detectors/knowledge-island.js";
import { detectSilentRisks } from "../detectors/silent-risk.js";
import { validateFinding, type RejectionReason, type SourceProbe } from "../evidence/validator.js";
import { EvidenceSchema, FindingSchema, type Evidence, type Finding } from "../types/models.js";
import { DEFAULT_DETECTION_CONFIG, validateDetectionConfig, type DetectionConfig } from "./config.js";
import type { Candidate } from "./candidates.js";
import type { RecordAccess, SourceSnapshot } from "./snapshot.js";

export interface VerifiedFinding {
  finding: Finding;
  evidence: Evidence[];
}

export interface RejectedFinding {
  findingId: string;
  ruleId: string;
  reasons: RejectionReason[];
}

export interface ExcludedRecord {
  recordId: string;
  kind: "ISSUE" | "COMMENT" | "LINK" | "DOCUMENT" | "ACTIVITY";
  reason: "UNVERIFIABLE" | "INACCESSIBLE" | "WORKSPACE_MISMATCH" | "ENDPOINT_NOT_VISIBLE";
}

export interface DetectionOutput {
  findings: VerifiedFinding[];
  rejected: RejectedFinding[];
  /** Records withheld before detection. Only ids and reasons are returned, never content. */
  excluded: ExcludedRecord[];
}

export interface RunOptions {
  config?: Partial<DetectionConfig>;
  registry?: RuleRegistry;
}

type Reason = ExcludedRecord["reason"];

function accessProblem(access: RecordAccess | undefined, workspaceId: string): Reason | null {
  if (!access || !access.verifiable) return "UNVERIFIABLE";
  if (access.workspaceId !== workspaceId) return "WORKSPACE_MISMATCH";
  if (!access.accessible) return "INACCESSIBLE";
  return null;
}

/**
 * Removes every record the current user cannot verify, cannot access, or that belongs to
 * another workspace, before any detector runs. Detectors therefore never see withheld content.
 */
export function filterVisible(snapshot: SourceSnapshot): { visible: SourceSnapshot; excluded: ExcludedRecord[] } {
  const excluded: ExcludedRecord[] = [];
  const restricted = new Set(snapshot.restrictedIssueKeys);

  const issues = snapshot.issues.filter((i) => {
    const reason = accessProblem(snapshot.access[i.id], snapshot.workspaceId);
    if (reason === null) return true;
    excluded.push({ recordId: i.id, kind: "ISSUE", reason });
    if (reason === "INACCESSIBLE" || reason === "WORKSPACE_MISMATCH") restricted.add(i.key);
    return false;
  });
  const visibleIssueIds = new Set(issues.map((i) => i.id));

  const comments = snapshot.comments.filter((c) => {
    const reason = accessProblem(snapshot.access[c.id], snapshot.workspaceId);
    if (reason === null && visibleIssueIds.has(c.issueId)) return true;
    excluded.push({ recordId: c.id, kind: "COMMENT", reason: reason ?? "ENDPOINT_NOT_VISIBLE" });
    return false;
  });

  const links = snapshot.links.filter((l) => {
    const reason = accessProblem(snapshot.access[l.id], snapshot.workspaceId);
    if (reason === null && visibleIssueIds.has(l.sourceIssueId) && visibleIssueIds.has(l.targetIssueId)) return true;
    excluded.push({ recordId: l.id, kind: "LINK", reason: reason ?? "ENDPOINT_NOT_VISIBLE" });
    return false;
  });

  const documents = snapshot.documents
    .filter((d) => {
      const reason = accessProblem(snapshot.access[d.id], snapshot.workspaceId);
      if (reason === null) return true;
      excluded.push({ recordId: d.id, kind: "DOCUMENT", reason });
      return false;
    })
    .map((d) => ({ ...d, linkedIssueIds: d.linkedIssueIds.filter((id) => visibleIssueIds.has(id)) }));

  const visibleDocIds = new Set(documents.map((d) => d.id));
  const activity = snapshot.activity.filter((a) => {
    const reason = accessProblem(snapshot.access[a.id], snapshot.workspaceId);
    const targetVisible = visibleIssueIds.has(a.targetId) || visibleDocIds.has(a.targetId);
    if (reason === null && targetVisible) return true;
    excluded.push({ recordId: a.id, kind: "ACTIVITY", reason: reason ?? "ENDPOINT_NOT_VISIBLE" });
    return false;
  });

  excluded.sort((a, b) => a.recordId.localeCompare(b.recordId));
  return {
    visible: { ...snapshot, issues, comments, links, documents, activity, restrictedIssueKeys: [...restricted].sort() },
    excluded,
  };
}

/**
 * Deterministic pipeline: filter -> detect -> validate -> classify staleness -> dedupe -> sort.
 * Same input always produces the same output. Pure: no I/O.
 */
export function runDetection(snapshot: SourceSnapshot, options: RunOptions = {}): DetectionOutput {
  const config: DetectionConfig = validateDetectionConfig({ ...DEFAULT_DETECTION_CONFIG, ...options.config });
  const registry = options.registry ?? createDefaultRuleRegistry();
  const { visible, excluded } = filterVisible(snapshot);

  const candidates: Candidate[] = [
    ...detectRealityGaps(visible, config),
    ...detectHiddenDependencies(visible, config),
    ...detectKnowledgeIslands(visible, config),
    ...detectSilentRisks(visible, config),
  ];

  const findings: VerifiedFinding[] = [];
  const rejected: RejectedFinding[] = [];
  const seen = new Set<string>();
  const now = snapshot.now;
  const staleBefore = now.getTime() - config.staleAfterMs;

  for (const c of candidates) {
    const rule = registry.get(c.ruleId);
    if (rule.detector !== c.detectorType) {
      throw new Error(`Detector ${c.detectorType} emitted rule ${c.ruleId} which belongs to ${rule.detector}`);
    }
    const findingId = `${c.ruleId}:${c.subjectParts.join("|")}`;
    if (seen.has(findingId)) continue;
    seen.add(findingId);

    const isStale = c.evidence.some((e) => e.sourceUpdatedAt.getTime() < staleBefore);
    const finding: Finding = {
      id: findingId,
      workspaceId: snapshot.workspaceId,
      detectorType: c.detectorType,
      ruleId: c.ruleId,
      ruleVersion: rule.version,
      severity: c.severity,
      status: isStale ? "NEEDS_RECHECK" : "OPEN",
      summary: c.summary,
      explanation: c.explanation,
      confidence: c.confidence,
      createdAt: now,
      updatedAt: now,
      lastVerifiedAt: now,
    };
    // One evidence item per source record and location. Exact duplicates are dropped.
    const evidenceKey = (e: { sourceId: string; location?: { start: number; end: number } }): string =>
      e.location ? `${e.sourceId}@${e.location.start}-${e.location.end}` : e.sourceId;
    const uniqueEvidence = c.evidence.filter((e, i, all) => all.findIndex((o) => evidenceKey(o) === evidenceKey(e)) === i);
    const evidence: Evidence[] = uniqueEvidence.map((e) => ({
      id: `${findingId}#${evidenceKey(e)}`,
      findingId,
      sourceType: e.sourceType,
      sourceId: e.sourceId,
      ...(e.sourceUrl !== undefined ? { sourceUrl: e.sourceUrl } : {}),
      excerpt: e.excerpt,
      ...(e.location !== undefined ? { location: e.location } : {}),
      ...(e.truncated !== undefined ? { truncated: e.truncated } : {}),
      sourceUpdatedAt: e.sourceUpdatedAt,
      capturedAt: now,
    }));

    const probes: Record<string, SourceProbe> = {};
    for (const ev of evidence) {
      const access = visible.access[ev.sourceId];
      probes[ev.id] = access ?? { verifiable: false, accessible: false, workspaceId: "" };
    }

    const check = validateFinding({
      finding,
      evidence,
      probes,
      ...(c.relationshipValidated !== undefined ? { relationshipValidated: c.relationshipValidated } : {}),
    });
    if (!check.valid) {
      rejected.push({ findingId, ruleId: c.ruleId, reasons: check.reasons });
      continue;
    }

    // Internal invariant checks: a malformed finding is a programmer error and must not be silently kept.
    FindingSchema.parse(finding);
    for (const ev of evidence) EvidenceSchema.parse(ev);
    findings.push({ finding, evidence });
  }

  findings.sort((a, b) => a.finding.id.localeCompare(b.finding.id));
  rejected.sort((a, b) => a.findingId.localeCompare(b.findingId));
  return { findings, rejected, excluded };
}
