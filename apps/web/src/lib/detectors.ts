/**
 * Client-side mirror of the server's detection-config rules (packages/core validateDetectionConfig and
 * apps/api parseDetectionPatch). The server is the authority; this only gives immediate feedback.
 */
export interface DetectorForm {
  activityWindowDays: number;
  staleAfterDays: number;
  minContributionEvents: number;
  concentrationThreshold: number;
  minDocumentEvents: number;
  minDocumentContributors: number;
  maxChainDepth: number;
  criticalComponents: string[];
  readyReleaseStatuses: string[];
  requiredReviewLabel: string;
  optionalChildLabel: string;
  requiredDocLabel: string;
  approvedDocStatuses: string[];
  trackedRiskLabels: string[];
}

export function validateForm(f: DetectorForm): Record<string, string> {
  const errors: Record<string, string> = {};
  const int = (k: string, v: number, min: number, max: number) => {
    if (!Number.isInteger(v) || v < min || v > max) errors[k] = `Must be a whole number from ${min} to ${max}.`;
  };
  int("activityWindowDays", f.activityWindowDays, 1, 730);
  int("staleAfterDays", f.staleAfterDays, 1, 730);
  int("minContributionEvents", f.minContributionEvents, 1, 10000);
  int("minDocumentEvents", f.minDocumentEvents, 1, 10000);
  int("minDocumentContributors", f.minDocumentContributors, 1, 100);
  int("maxChainDepth", f.maxChainDepth, 1, 20);
  if (!(f.concentrationThreshold > 0 && f.concentrationThreshold <= 1))
    errors["concentrationThreshold"] = "Must be greater than 0 and at most 1.";
  for (const [k, v] of Object.entries({
    requiredReviewLabel: f.requiredReviewLabel,
    optionalChildLabel: f.optionalChildLabel,
    requiredDocLabel: f.requiredDocLabel,
  })) {
    if (v.trim().length === 0 || v.length > 64) errors[k] = "Required, up to 64 characters.";
  }
  if (f.criticalComponents.length > 50) errors["criticalComponents"] = "At most 50 components.";
  if (f.readyReleaseStatuses.length === 0)
    errors["readyReleaseStatuses"] = "Add at least one ready status, or no release will ever be flagged.";
  return errors;
}

export function toPatch(f: DetectorForm): Record<string, unknown> {
  return {
    activityWindowMs: f.activityWindowDays * 86_400_000,
    staleAfterMs: f.staleAfterDays * 86_400_000,
    minContributionEvents: f.minContributionEvents,
    concentrationThreshold: f.concentrationThreshold,
    minDocumentEvents: f.minDocumentEvents,
    minDocumentContributors: f.minDocumentContributors,
    maxChainDepth: f.maxChainDepth,
    criticalComponents: f.criticalComponents,
    readyReleaseStatuses: f.readyReleaseStatuses,
    requiredReviewLabel: f.requiredReviewLabel,
    optionalChildLabel: f.optionalChildLabel,
    requiredDocLabel: f.requiredDocLabel,
    approvedDocStatuses: f.approvedDocStatuses,
    trackedRiskLabels: f.trackedRiskLabels,
  };
}

export function fromDetection(d: Record<string, unknown>): DetectorForm {
  const day = 86_400_000;
  return {
    activityWindowDays: Math.round(Number(d["activityWindowMs"]) / day),
    staleAfterDays: Math.round(Number(d["staleAfterMs"]) / day),
    minContributionEvents: Number(d["minContributionEvents"]),
    concentrationThreshold: Number(d["concentrationThreshold"]),
    minDocumentEvents: Number(d["minDocumentEvents"]),
    minDocumentContributors: Number(d["minDocumentContributors"]),
    maxChainDepth: Number(d["maxChainDepth"]),
    criticalComponents: [...(d["criticalComponents"] as string[])],
    readyReleaseStatuses: [...(d["readyReleaseStatuses"] as string[])],
    requiredReviewLabel: String(d["requiredReviewLabel"]),
    optionalChildLabel: String(d["optionalChildLabel"]),
    requiredDocLabel: String(d["requiredDocLabel"]),
    approvedDocStatuses: [...(d["approvedDocStatuses"] as string[])],
    trackedRiskLabels: [...(d["trackedRiskLabels"] as string[])],
  };
}
