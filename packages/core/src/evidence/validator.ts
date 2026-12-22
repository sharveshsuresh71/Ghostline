import type { Evidence, Finding } from "../types/models.js";

export type RejectionReason =
  | "MISSING_EVIDENCE"
  | "WORKSPACE_MISMATCH"
  | "UNVERIFIABLE_SOURCE"
  | "INACCESSIBLE_SOURCE"
  | "UNVALIDATED_RELATIONSHIP";

export interface ValidationResult {
  valid: boolean;
  reasons: RejectionReason[];
}

/** Source-record state as observed by a connector during this validation pass. */
export interface SourceProbe {
  /** Connector could load the source record. */
  verifiable: boolean;
  /** Current user is permitted to see the record. */
  accessible: boolean;
  /** Workspace the source record belongs to. */
  workspaceId: string;
}

export interface ValidationInput {
  finding: Finding;
  evidence: readonly Evidence[];
  /** Keyed by evidence.id. Missing probe means the source was never verified. */
  probes: Readonly<Record<string, SourceProbe>>;
  /** Whether the relationship behind a relationship-based finding was validated. */
  relationshipValidated?: boolean;
}

/**
 * Validates that a finding is backed by verifiable, accessible, same-workspace evidence.
 * Pure function: performs no I/O. The caller supplies source probes.
 */
export function validateFinding(input: ValidationInput): ValidationResult {
  const reasons = new Set<RejectionReason>();
  const { finding, evidence, probes } = input;

  if (evidence.length === 0) reasons.add("MISSING_EVIDENCE");

  for (const ev of evidence) {
    if (ev.findingId !== finding.id) reasons.add("MISSING_EVIDENCE");
    const probe = probes[ev.id];
    if (!probe) {
      reasons.add("UNVERIFIABLE_SOURCE");
      continue;
    }
    if (!probe.verifiable) reasons.add("UNVERIFIABLE_SOURCE");
    if (!probe.accessible) reasons.add("INACCESSIBLE_SOURCE");
    if (probe.workspaceId !== finding.workspaceId) reasons.add("WORKSPACE_MISMATCH");
  }

  if (input.relationshipValidated === false) reasons.add("UNVALIDATED_RELATIONSHIP");

  return { valid: reasons.size === 0, reasons: [...reasons] };
}
