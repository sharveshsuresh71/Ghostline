import { describe, it, expect } from "vitest";
import { validateForm, toPatch, fromDetection, type DetectorForm } from "../src/lib/detectors";

const base: DetectorForm = {
  activityWindowDays: 90,
  staleAfterDays: 90,
  minContributionEvents: 5,
  concentrationThreshold: 0.9,
  minDocumentEvents: 3,
  minDocumentContributors: 2,
  maxChainDepth: 8,
  criticalComponents: ["auth"],
  readyReleaseStatuses: ["Ready for Release"],
  requiredReviewLabel: "security-review",
  optionalChildLabel: "optional",
  requiredDocLabel: "required-doc",
  approvedDocStatuses: ["Approved"],
  trackedRiskLabels: ["risk"],
};

describe("detector configuration validation (mirrors the server)", () => {
  it("accepts the defaults", () => {
    expect(validateForm(base)).toEqual({});
  });
  it("rejects a concentration threshold above 1 or at 0", () => {
    expect(validateForm({ ...base, concentrationThreshold: 1.5 })).toHaveProperty("concentrationThreshold");
    expect(validateForm({ ...base, concentrationThreshold: 0 })).toHaveProperty("concentrationThreshold");
  });
  it("rejects fractional or zero sample sizes", () => {
    expect(validateForm({ ...base, minContributionEvents: 0 })).toHaveProperty("minContributionEvents");
    expect(validateForm({ ...base, minDocumentEvents: 2.5 })).toHaveProperty("minDocumentEvents");
  });
  it("rejects an empty required label", () => {
    expect(validateForm({ ...base, requiredReviewLabel: "   " })).toHaveProperty("requiredReviewLabel");
  });
  it("warns when no ready release status is configured", () => {
    expect(validateForm({ ...base, readyReleaseStatuses: [] })).toHaveProperty("readyReleaseStatuses");
  });
  it("converts days to milliseconds for the API and back", () => {
    const patch = toPatch(base);
    expect(patch["staleAfterMs"]).toBe(90 * 86_400_000);
    const back = fromDetection({
      activityWindowMs: 30 * 86_400_000,
      staleAfterMs: 7 * 86_400_000,
      minContributionEvents: 4,
      concentrationThreshold: 0.8,
      minDocumentEvents: 3,
      minDocumentContributors: 2,
      maxChainDepth: 8,
      criticalComponents: [],
      readyReleaseStatuses: ["Ready"],
      requiredReviewLabel: "r",
      optionalChildLabel: "o",
      requiredDocLabel: "d",
      approvedDocStatuses: [],
      trackedRiskLabels: [],
    });
    expect(back.activityWindowDays).toBe(30);
    expect(back.staleAfterDays).toBe(7);
  });
});
