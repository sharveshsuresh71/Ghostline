export interface DetectionConfig {
  /** Evidence whose source was updated before now - staleAfterMs is marked NEEDS_RECHECK. */
  staleAfterMs: number;
  releaseIssueType: string;
  /** Release statuses that claim the release is ready. */
  readyReleaseStatuses: readonly string[];
  /** Child issues with this label are required reviews. */
  requiredReviewLabel: string;
  /** Child issues with this label are not required for parent completion. */
  optionalChildLabel: string;
  /** Documents with this label are required before linked issues are Done. */
  requiredDocLabel: string;
  /** Document statuses that count as approved. */
  approvedDocStatuses: readonly string[];
  /** Maximum number of blocker links followed when searching for chains. */
  maxChainDepth: number;

  /** Components whose concentration is measured (KI-001). Empty means KI-001 is inactive. */
  criticalComponents: readonly string[];
  /** Issue priorities treated as critical for KI-003 and SR checks. */
  criticalPriorities: readonly string[];
  /** Label that marks an issue as critical. */
  criticalLabel: string;
  /** Activity window for contributor measurements. */
  activityWindowMs: number;
  /** Minimum attributable events before a concentration is reported. Protects against small samples. */
  minContributionEvents: number;
  /** Share of events from one contributor at or above which KI-001 fires. */
  concentrationThreshold: number;
  /** Minimum attributable edits before a document is assessed for diversity (KI-002). */
  minDocumentEvents: number;
  /** Document with fewer distinct contributors than this is flagged (KI-002). */
  minDocumentContributors: number;

  /** Labels that mark an existing tracked risk or blocker. */
  trackedRiskLabels: readonly string[];
  /** Issue type that represents a tracked risk. */
  trackedRiskIssueType: string;
  /** Label that marks a follow-up item for a temporary workaround. */
  followUpLabel: string;
}

const DAY_MS = 86_400_000;

export const DEFAULT_DETECTION_CONFIG: DetectionConfig = {
  staleAfterMs: 90 * DAY_MS,
  releaseIssueType: "Release",
  readyReleaseStatuses: ["Ready for Release", "Ready"],
  requiredReviewLabel: "security-review",
  optionalChildLabel: "optional",
  requiredDocLabel: "required-doc",
  approvedDocStatuses: ["Approved", "Published"],
  maxChainDepth: 8,
  criticalComponents: [],
  criticalPriorities: ["HIGH", "HIGHEST"],
  criticalLabel: "critical",
  activityWindowMs: 90 * DAY_MS,
  minContributionEvents: 5,
  concentrationThreshold: 0.9,
  minDocumentEvents: 3,
  minDocumentContributors: 2,
  trackedRiskLabels: ["risk", "blocker"],
  trackedRiskIssueType: "Risk",
  followUpLabel: "follow-up",
};

/**
 * Rejects configurations that would silently disable or distort detection.
 * Throws with every problem listed, so a bad setting is never ignored.
 */
export function validateDetectionConfig(cfg: DetectionConfig): DetectionConfig {
  const problems: string[] = [];
  const intAtLeastOne = (name: keyof DetectionConfig, value: number): void => {
    if (!Number.isInteger(value) || value < 1) problems.push(`${name} must be an integer >= 1 (got ${value})`);
  };
  const positive = (name: keyof DetectionConfig, value: number): void => {
    if (!(Number.isFinite(value) && value > 0)) problems.push(`${name} must be a positive number (got ${value})`);
  };
  intAtLeastOne("maxChainDepth", cfg.maxChainDepth);
  intAtLeastOne("minContributionEvents", cfg.minContributionEvents);
  intAtLeastOne("minDocumentEvents", cfg.minDocumentEvents);
  intAtLeastOne("minDocumentContributors", cfg.minDocumentContributors);
  positive("staleAfterMs", cfg.staleAfterMs);
  positive("activityWindowMs", cfg.activityWindowMs);
  if (!(cfg.concentrationThreshold > 0 && cfg.concentrationThreshold <= 1)) {
    problems.push(`concentrationThreshold must be in (0, 1] (got ${cfg.concentrationThreshold})`);
  }
  if (problems.length > 0) throw new Error(`Invalid detection config: ${problems.join("; ")}`);
  return cfg;
}
