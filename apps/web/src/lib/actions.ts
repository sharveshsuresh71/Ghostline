/**
 * Presentation rules for approval controls. These only decide which buttons to SHOW. The API enforces
 * every rule again on each request (roles, self-approval, status, evidence and fresh detection).
 */
export type ApprovalStatus = "PENDING" | "APPROVED" | "REJECTED" | "EXECUTING" | "EXECUTED" | "FAILED" | "UNKNOWN";

export const STATUS_GROUPS: { status: ApprovalStatus; label: string }[] = [
  { status: "PENDING", label: "Pending approval" },
  { status: "APPROVED", label: "Approved, not executed" },
  { status: "EXECUTING", label: "Executing" },
  { status: "EXECUTED", label: "Completed" },
  { status: "FAILED", label: "Failed or blocked" },
  { status: "UNKNOWN", label: "Outcome unknown" },
  { status: "REJECTED", label: "Rejected" },
];

export interface Affordances {
  canApprove: boolean;
  canReject: boolean;
  canExecute: boolean;
  reason: string | null;
}

/**
 * Which controls to show for an action, given the viewer's roles and identity.
 * The server remains the authority: a shown control can still be refused.
 */
export function affordances(status: string, roles: readonly string[], viewer: string, proposedBy: string | undefined): Affordances {
  const approver = roles.includes("approver") || roles.includes("admin");
  const executor = roles.includes("executor") || roles.includes("admin");
  if (status === "PENDING") {
    if (!approver) return { canApprove: false, canReject: false, canExecute: false, reason: "Your role cannot approve actions." };
    if (proposedBy === viewer)
      return {
        canApprove: false,
        canReject: true,
        canExecute: false,
        reason: "You proposed this action; another approver must approve it.",
      };
    return { canApprove: true, canReject: true, canExecute: false, reason: null };
  }
  if (status === "APPROVED") {
    if (!executor) return { canApprove: false, canReject: false, canExecute: false, reason: "Your role cannot execute actions." };
    return { canApprove: false, canReject: false, canExecute: true, reason: null };
  }
  if (status === "UNKNOWN") {
    return {
      canApprove: false,
      canReject: false,
      canExecute: false,
      reason: "The write may or may not have reached the source. Reconcile before anything else.",
    };
  }
  return { canApprove: false, canReject: false, canExecute: false, reason: null };
}

/** Plain-language explanation of a failure or block, from the stored execution result. */
export function explainResult(status: string, result: string | undefined): string | null {
  if (!result) return null;
  if (status === "UNKNOWN") return "The outcome of the write could not be confirmed. The write was not retried.";
  if (result.startsWith("blocked:")) return `Execution was blocked before any write: ${result.slice("blocked:".length).trim()}`;
  if (result.startsWith("rejected by source")) return `The source refused the write: ${result.slice("rejected by source:".length).trim()}`;
  if (result.startsWith("ref:") || result.startsWith("reconciled"))
    return "Completed. The result reference is stored in the audit timeline.";
  if (result.startsWith("rejected by")) return `Rejected: ${result.replace(/^rejected by [^:]+:\s*/, "")}`;
  return result;
}

export function groupByStatus<T extends { approvalStatus: string }>(items: readonly T[]): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const g of STATUS_GROUPS) out[g.status] = [];
  for (const it of items) (out[it.approvalStatus] ??= []).push(it);
  return out;
}

/** Filters audit entries by free text, action type, outcome and actor, then sorts by time. */
export function filterAudit<T extends { actionType: string; outcome: string; actorId: string; targetId: string; timestamp: string }>(
  items: readonly T[],
  f: { text?: string; actionType?: string; outcome?: string; actor?: string; order: "newest" | "oldest" },
): T[] {
  const needle = (f.text ?? "").trim().toLowerCase();
  const out = items.filter(
    (e) =>
      (!f.actionType || e.actionType === f.actionType) &&
      (!f.outcome || e.outcome === f.outcome) &&
      (!f.actor || e.actorId === f.actor) &&
      (!needle || `${e.actionType} ${e.targetId} ${e.actorId}`.toLowerCase().includes(needle)),
  );
  return out.sort((a, b) => (f.order === "newest" ? -1 : 1) * (Date.parse(a.timestamp) - Date.parse(b.timestamp)));
}
