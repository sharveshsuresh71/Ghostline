import type { FindingStatus } from "../types/models.js";

/**
 * Allowed finding status transitions. Any transition not listed is rejected.
 * Terminal states (DISMISSED, RESOLVED) may only be reopened to NEEDS_RECHECK.
 */
export const TRANSITIONS: Readonly<Record<FindingStatus, readonly FindingStatus[]>> = {
  OPEN: ["INVESTIGATING", "NEEDS_RECHECK", "CONFIRMED", "DISMISSED"],
  INVESTIGATING: ["OPEN", "NEEDS_RECHECK", "CONFIRMED", "DISMISSED", "RESOLVED"],
  NEEDS_RECHECK: ["OPEN", "INVESTIGATING", "CONFIRMED", "DISMISSED", "RESOLVED"],
  CONFIRMED: ["NEEDS_RECHECK", "RESOLVED"],
  DISMISSED: ["NEEDS_RECHECK"],
  RESOLVED: ["NEEDS_RECHECK"],
};

export function canTransition(from: FindingStatus, to: FindingStatus): boolean {
  return from === to ? false : TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: FindingStatus,
    public readonly to: FindingStatus,
  ) {
    super(`Invalid finding status transition: ${from} -> ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export function assertTransition(from: FindingStatus, to: FindingStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}
