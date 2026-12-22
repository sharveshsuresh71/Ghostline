import type { Candidate } from "../detection/candidates.js";
import { docEvidence, issueEvidence } from "../detection/candidates.js";
import type { DetectionConfig } from "../detection/config.js";
import type { IssueRecord, SourceSnapshot } from "../detection/snapshot.js";

const sortById = <T extends { id: string }>(xs: readonly T[]): T[] => [...xs].sort((a, b) => a.id.localeCompare(b.id));

/** RG-001, RG-002, RG-003. Pure: input snapshot in, candidates out. */
export function detectRealityGaps(snapshot: SourceSnapshot, cfg: DetectionConfig): Candidate[] {
  const issues = sortById(snapshot.issues);
  const documents = sortById(snapshot.documents);
  const children = new Map<string, IssueRecord[]>();
  for (const issue of issues) {
    if (issue.parentId === undefined) continue;
    const list = children.get(issue.parentId) ?? [];
    list.push(issue);
    children.set(issue.parentId, list);
  }
  const out: Candidate[] = [];

  // RG-001: release marked ready while a required review child is not Done.
  for (const release of issues) {
    if (release.issueType !== cfg.releaseIssueType) continue;
    if (!cfg.readyReleaseStatuses.includes(release.status)) continue;
    const openReviews = (children.get(release.id) ?? []).filter(
      (c) => c.labels.includes(cfg.requiredReviewLabel) && c.statusCategory !== "DONE",
    );
    if (openReviews.length === 0) continue;
    out.push({
      ruleId: "RG-001",
      detectorType: "REALITY_GAP",
      severity: "HIGH",
      confidence: "HIGH",
      subjectParts: [release.id],
      summary: `Release ${release.key} is "${release.status}" with an open required review`,
      explanation:
        `Release ${release.key} has status "${release.status}", but required review issue(s) ` +
        `${openReviews.map((r) => `${r.key} ("${r.status}")`).join(", ")} labeled "${cfg.requiredReviewLabel}" are not Done. ` +
        "Basis: Jira parent-child relationship and status categories.",
      evidence: [issueEvidence(release), ...openReviews.map(issueEvidence)],
      relationshipValidated: true,
    });
  }

  // RG-002: parent is Done while a required child remains open.
  for (const parent of issues) {
    if (parent.statusCategory !== "DONE") continue;
    const openChildren = (children.get(parent.id) ?? []).filter(
      (c) => c.statusCategory !== "DONE" && !c.labels.includes(cfg.optionalChildLabel),
    );
    if (openChildren.length === 0) continue;
    out.push({
      ruleId: "RG-002",
      detectorType: "REALITY_GAP",
      severity: "HIGH",
      confidence: "HIGH",
      subjectParts: [parent.id],
      summary: `${parent.key} is Done with ${openChildren.length} open required child issue(s)`,
      explanation:
        `${parent.key} is Done, but child issue(s) ${openChildren.map((c) => `${c.key} ("${c.status}")`).join(", ")} ` +
        `are not Done and are not labeled "${cfg.optionalChildLabel}". Basis: Jira parent-child relationship.`,
      evidence: [issueEvidence(parent), ...openChildren.map(issueEvidence)],
      relationshipValidated: true,
    });
  }

  // RG-003: issue is Done while a linked required document has a recorded non-approved status.
  for (const issue of issues) {
    if (issue.statusCategory !== "DONE") continue;
    for (const doc of documents) {
      if (!doc.linkedIssueIds.includes(issue.id)) continue;
      if (!doc.labels.includes(cfg.requiredDocLabel)) continue;
      // Do not assume an approval status exists. No recorded status means no finding.
      if (doc.status === undefined) continue;
      if (cfg.approvedDocStatuses.includes(doc.status)) continue;
      out.push({
        ruleId: "RG-003",
        detectorType: "REALITY_GAP",
        severity: "HIGH",
        confidence: "HIGH",
        subjectParts: [issue.id, doc.id],
        summary: `${issue.key} is Done while required document "${doc.title}" is "${doc.status}"`,
        explanation:
          `${issue.key} is Done, but the linked document "${doc.title}" carries the label ` +
          `"${cfg.requiredDocLabel}" and has status "${doc.status}", which is not an approved status. ` +
          "Basis: document link and recorded document status.",
        evidence: [issueEvidence(issue), docEvidence(doc)],
        relationshipValidated: true,
      });
    }
  }
  return out;
}
