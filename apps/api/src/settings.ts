import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_DETECTION_CONFIG, validateDetectionConfig, type DetectionConfig } from "@ghostline/core";
import { z } from "zod";

/** Detection settings are stored in a JSON file next to the database (local use). */
export interface AppSettings {
  detection: DetectionConfig;
}

const DetectionPatch = z
  .object({
    staleAfterMs: z.number().int().positive().optional(),
    readyReleaseStatuses: z.array(z.string().min(1).max(64)).max(20).optional(),
    requiredReviewLabel: z.string().min(1).max(64).optional(),
    optionalChildLabel: z.string().min(1).max(64).optional(),
    requiredDocLabel: z.string().min(1).max(64).optional(),
    approvedDocStatuses: z.array(z.string().min(1).max(64)).max(20).optional(),
    maxChainDepth: z.number().int().min(1).max(20).optional(),
    criticalComponents: z.array(z.string().min(1).max(128)).max(50).optional(),
    criticalPriorities: z.array(z.string().min(1).max(16)).max(6).optional(),
    activityWindowMs: z.number().int().positive().optional(),
    minContributionEvents: z.number().int().min(1).max(10_000).optional(),
    concentrationThreshold: z.number().gt(0).max(1).optional(),
    minDocumentEvents: z.number().int().min(1).max(10_000).optional(),
    minDocumentContributors: z.number().int().min(1).max(100).optional(),
    trackedRiskLabels: z.array(z.string().min(1).max(64)).max(20).optional(),
  })
  .strict();

export type DetectionPatchInput = z.infer<typeof DetectionPatch>;

export function parseDetectionPatch(input: unknown): DetectionPatchInput {
  return DetectionPatch.parse(input);
}

export function loadSettings(file: string | undefined): AppSettings {
  if (file && existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as AppSettings;
    return { detection: validateDetectionConfig({ ...DEFAULT_DETECTION_CONFIG, ...saved.detection }) };
  }
  return { detection: validateDetectionConfig({ ...DEFAULT_DETECTION_CONFIG, criticalComponents: ["auth"] }) };
}

export function saveSettings(file: string | undefined, settings: AppSettings): void {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(settings, null, 2));
}

/** Merges a validated patch and rejects configurations that would disable detection. */
export function applyPatch(current: AppSettings, patch: DetectionPatchInput): AppSettings {
  return { detection: validateDetectionConfig({ ...current.detection, ...patch }) };
}
