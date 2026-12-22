import { createHash, randomUUID } from "node:crypto";
import type { Action, Evidence, Finding, FindingStatus } from "@ghostline/core";
import type { Scope, StorageRepository } from "@ghostline/storage";
import { WriteRejectedError, type ExactOperation, type JiraWriter, type SourceReader } from "./connector.js";
import type { WorkspacePolicy } from "./policy.js";

export type ActionErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "NOT_ELIGIBLE"
  | "FINDING_NOT_ACTIVE"
  | "INVALID_STATE"
  | "DUPLICATE"
  | "EXPIRED"
  | "STALE_EVIDENCE"
  | "TARGET_UNAVAILABLE"
  | "WRITE_FAILED"
  | "OUTCOME_UNKNOWN";

export class ActionError extends Error {
  constructor(
    message: string,
    public readonly code: ActionErrorCode,
  ) {
    super(message);
    this.name = "ActionError";
  }
}

export interface Actor {
  id: string;
}

export type ProposalOperation = "ADD_EVIDENCE_COMMENT" | "PROPOSE_BLOCKER";

export interface ProposeInput {
  findingId: string;
  operation: ProposalOperation;
  target: { issueId: string; issueKey: string; projectKey: string };
  /** Required for PROPOSE_BLOCKER: the issue that will block the target. Must be cited by the finding. */
  blocker?: { issueId: string; issueKey: string };
}

export interface ActionServiceDeps {
  repo: StorageRepository;
  reader: SourceReader;
  writer: JiraWriter;
  policy: WorkspacePolicy;
  clock?: () => Date;
  newId?: () => string;
  proposalTtlMs?: number;
  /**
   * Re-runs the relevant detector against fresh source data. Returns stillActive=false when the finding is no
   * longer produced. Called immediately before any corrective write.
   */
  redetect?: (scope: Scope, findingId: string) => Promise<{ stillActive: boolean; reason?: string }>;
}

/** Finding statuses for which an action may be proposed, approved or executed. */
export const ACTIVE_FINDING_STATUSES: readonly FindingStatus[] = ["OPEN", "INVESTIGATING", "CONFIRMED"];

const DEFAULT_TTL_MS = 72 * 60 * 60 * 1000;

interface SnapshotEvidence {
  evidenceId: string;
  sourceId: string;
  sourceUpdatedAt: string;
}

/**
 * Proposal, approval and execution workflow. Every decision is audited. Rejections and failed checks
 * are audited too. A write reaches the connector only after approval, a fresh revalidation, and a
 * successful compare-and-set that claims the action.
 */
export class ActionService {
  private readonly repo: StorageRepository;
  private readonly reader: SourceReader;
  private readonly writer: JiraWriter;
  private readonly policy: WorkspacePolicy;
  private readonly clock: () => Date;
  private readonly newId: () => string;
  private readonly ttlMs: number;
  private readonly redetect: ActionServiceDeps["redetect"];

  constructor(deps: ActionServiceDeps) {
    this.repo = deps.repo;
    this.reader = deps.reader;
    this.writer = deps.writer;
    this.policy = deps.policy;
    this.clock = deps.clock ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
    this.ttlMs = deps.proposalTtlMs ?? DEFAULT_TTL_MS;
    this.redetect = deps.redetect;
  }

  // ---------- audit ----------

  private async audit(
    scope: Scope,
    actorId: string,
    actionType: string,
    outcome: "SUCCESS" | "FAILURE" | "REJECTED" | "DENIED",
    targetId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.repo.appendAudit(scope, {
      id: this.newId(),
      workspaceId: scope.workspaceId,
      actorId: actorId.trim() === "" ? "unauthenticated" : actorId,
      actionType,
      targetId,
      timestamp: this.clock(),
      outcome,
      metadata,
    });
  }

  private requireActor(actor: Actor | undefined): string {
    if (!actor || typeof actor.id !== "string" || actor.id.trim() === "") {
      throw new ActionError("An authenticated user is required", "UNAUTHENTICATED");
    }
    return actor.id;
  }

  // ---------- proposals ----------

  /**
   * Creates an action proposal from a finding in this workspace. The proposal is deterministic: the same
   * finding, operation and target produce the same idempotency key, so proposing again returns the existing action.
   */
  async propose(scope: Scope, actor: Actor | undefined, input: ProposeInput): Promise<{ action: Action; created: boolean }> {
    const actorId = this.requireActor(actor);
    const target = input.target.issueId;
    if (!this.policy.canPropose(scope, actorId)) {
      await this.audit(scope, actorId, "PROPOSAL_DENIED", "DENIED", target, { reason: "not permitted to propose" });
      throw new ActionError("Not permitted to propose actions in this workspace", "FORBIDDEN");
    }

    const stored = await this.repo.getFinding(scope, input.findingId);
    if (!stored) throw new ActionError("Finding not found in this workspace", "NOT_FOUND");
    const { finding, evidence } = stored;

    const reject = async (code: ActionErrorCode, reason: string): Promise<never> => {
      await this.audit(scope, actorId, "PROPOSAL_REJECTED", "REJECTED", target, { findingId: finding.id, reason });
      throw new ActionError(reason, code);
    };

    if (!ACTIVE_FINDING_STATUSES.includes(finding.status)) {
      return reject("FINDING_NOT_ACTIVE", `Finding is ${finding.status}; actions require an active finding`);
    }
    const citedIds = new Set(evidence.map((e) => e.sourceId));
    if (!citedIds.has(input.target.issueId)) {
      return reject("NOT_ELIGIBLE", "Target issue is not cited by the finding's evidence");
    }
    if (input.operation === "PROPOSE_BLOCKER") {
      if (!input.blocker) return reject("NOT_ELIGIBLE", "A blocker issue is required for PROPOSE_BLOCKER");
      if (!citedIds.has(input.blocker.issueId)) {
        return reject("NOT_ELIGIBLE", "Blocker issue is not cited by the finding's evidence");
      }
      if (input.blocker.issueId === input.target.issueId) return reject("NOT_ELIGIBLE", "An issue cannot block itself");
    }

    const createdAt = this.clock();
    const expiresAt = new Date(createdAt.getTime() + this.ttlMs);
    // The key depends only on the operation identity, so it is stable across re-proposals.
    const idempotencyKey = createHash("sha256")
      .update(JSON.stringify([scope.workspaceId, finding.id, input.operation, input.target.issueId, input.blocker?.issueId ?? null]))
      .digest("hex")
      .slice(0, 40);
    const marker = `ghostline-action:${idempotencyKey}`;
    const body = this.commentBody(finding, evidence, marker);
    const change =
      input.operation === "ADD_EVIDENCE_COMMENT"
        ? { body }
        : { blockerIssueId: input.blocker!.issueId, blockerIssueKey: input.blocker!.issueKey, linkType: "Blocks", marker };

    const snapshots: SnapshotEvidence[] = [...evidence]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((e) => ({
        evidenceId: e.id,
        sourceId: e.sourceId,
        sourceUpdatedAt: e.sourceUpdatedAt ? e.sourceUpdatedAt.toISOString() : "",
      }));

    const payload: Record<string, unknown> = {
      operation: input.operation,
      workspaceId: scope.workspaceId,
      projectKey: input.target.projectKey,
      issueKey: input.target.issueKey,
      issueId: input.target.issueId,
      change,
      findingId: finding.id,
      findingRuleId: finding.ruleId,
      findingRuleVersion: finding.ruleVersion,
      evidenceIds: snapshots.map((s) => s.evidenceId),
      evidenceSnapshots: snapshots,
      proposedBy: actorId,
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      marker,
    };

    const result = await this.repo.createAction(scope, {
      id: this.newId(),
      findingId: finding.id,
      actionType: input.operation,
      targetId: input.target.issueId,
      payload,
      approvalStatus: "PENDING",
      idempotencyKey,
    });
    await this.audit(scope, actorId, result.created ? "PROPOSAL_CREATED" : "PROPOSAL_EXISTING", "SUCCESS", target, {
      actionId: result.action.id,
      operation: input.operation,
      issueKey: input.target.issueKey,
      findingId: finding.id,
    });
    return result;
  }

  private commentBody(finding: Finding, evidence: Evidence[], marker: string): string {
    const refs = [...new Set(evidence.map((e) => e.sourceId))].sort().join(", ");
    return `GHOSTLINE evidence note (${finding.ruleId} v${finding.ruleVersion}): ${finding.summary}. Source records: ${refs}. [${marker}]`;
  }

  async getProposal(scope: Scope, id: string): Promise<Action | null> {
    return this.repo.getAction(scope, id);
  }

  async listProposals(scope: Scope, filter: { findingId?: string; approvalStatus?: Action["approvalStatus"] } = {}): Promise<Action[]> {
    return this.repo.listActions(scope, filter);
  }

  // ---------- approval ----------

  private expired(action: Action): boolean {
    const exp = action.payload["expiresAt"];
    return typeof exp === "string" && this.clock().getTime() > Date.parse(exp);
  }

  private async loadAction(scope: Scope, actionId: string): Promise<Action> {
    const action = await this.repo.getAction(scope, actionId);
    if (!action) throw new ActionError("Action not found in this workspace", "NOT_FOUND");
    return action;
  }

  /** Approves a pending proposal. Records the approving user. Does not write to Jira. */
  async approve(scope: Scope, actor: Actor | undefined, actionId: string): Promise<Action> {
    const actorId = this.requireActor(actor);
    const action = await this.loadAction(scope, actionId);
    if (!this.policy.canApprove(scope, actorId)) {
      await this.audit(scope, actorId, "APPROVAL_DENIED", "DENIED", action.targetId, { actionId, reason: "not an approver" });
      throw new ActionError("Not permitted to approve actions in this workspace", "FORBIDDEN");
    }
    if (this.policy.requireSeparation && action.payload["proposedBy"] === actorId) {
      await this.audit(scope, actorId, "APPROVAL_DENIED", "DENIED", action.targetId, { actionId, reason: "self-approval" });
      throw new ActionError("A proposal cannot be approved by the user who proposed it", "FORBIDDEN");
    }
    if (action.approvalStatus !== "PENDING") {
      const isDuplicate =
        action.approvalStatus === "APPROVED" || action.approvalStatus === "EXECUTING" || action.approvalStatus === "EXECUTED";
      await this.audit(scope, actorId, isDuplicate ? "APPROVAL_DUPLICATE" : "APPROVAL_INVALID_STATE", "REJECTED", action.targetId, {
        actionId,
        currentStatus: action.approvalStatus,
      });
      throw new ActionError(`Action is ${action.approvalStatus}; approval is not possible`, isDuplicate ? "DUPLICATE" : "INVALID_STATE");
    }
    if (this.expired(action)) {
      await this.audit(scope, actorId, "APPROVAL_EXPIRED", "REJECTED", action.targetId, { actionId });
      throw new ActionError("Proposal has expired", "EXPIRED");
    }
    const finding = await this.repo.getFinding(scope, action.findingId);
    if (!finding || !ACTIVE_FINDING_STATUSES.includes(finding.finding.status)) {
      await this.audit(scope, actorId, "APPROVAL_REJECTED_FINDING", "REJECTED", action.targetId, {
        actionId,
        findingStatus: finding?.finding.status ?? "missing",
      });
      throw new ActionError("Finding is no longer active", "FINDING_NOT_ACTIVE");
    }
    const claimed = await this.repo.transitionAction(scope, actionId, "PENDING", "APPROVED", { approvedBy: actorId });
    if (!claimed) {
      await this.audit(scope, actorId, "APPROVAL_DUPLICATE", "REJECTED", action.targetId, { actionId });
      throw new ActionError("Action was already decided", "DUPLICATE");
    }
    await this.audit(scope, actorId, "APPROVED", "SUCCESS", action.targetId, {
      actionId,
      operation: action.payload["operation"],
      issueKey: action.payload["issueKey"],
    });
    return (await this.repo.getAction(scope, actionId)) ?? action;
  }

  /** Rejects a pending proposal. A rejected action can never be executed. */
  async reject(scope: Scope, actor: Actor | undefined, actionId: string, reason: string): Promise<Action> {
    const actorId = this.requireActor(actor);
    const action = await this.loadAction(scope, actionId);
    if (!this.policy.canApprove(scope, actorId)) {
      await this.audit(scope, actorId, "REJECTION_DENIED", "DENIED", action.targetId, { actionId });
      throw new ActionError("Not permitted to decide proposals in this workspace", "FORBIDDEN");
    }
    if (action.approvalStatus !== "PENDING") {
      await this.audit(scope, actorId, "REJECTION_INVALID_STATE", "REJECTED", action.targetId, {
        actionId,
        currentStatus: action.approvalStatus,
      });
      throw new ActionError(`Action is ${action.approvalStatus}; rejection is not possible`, "INVALID_STATE");
    }
    const claimed = await this.repo.transitionAction(scope, actionId, "PENDING", "REJECTED", {
      executionResult: `rejected by ${actorId}: ${reason.slice(0, 500)}`,
    });
    if (!claimed) throw new ActionError("Action was already decided", "DUPLICATE");
    await this.audit(scope, actorId, "REJECTED", "SUCCESS", action.targetId, {
      actionId,
      operation: action.payload["operation"],
      issueKey: action.payload["issueKey"],
      reason: reason.slice(0, 500),
    });
    return (await this.repo.getAction(scope, actionId)) ?? action;
  }

  // ---------- execution ----------

  private buildOperation(action: Action): ExactOperation {
    const p = action.payload;
    const base = {
      workspaceId: String(p["workspaceId"]),
      issueId: String(p["issueId"]),
      issueKey: String(p["issueKey"]),
      projectKey: String(p["projectKey"]),
      idempotencyMarker: String(p["marker"]),
    };
    if (p["operation"] === "ADD_EVIDENCE_COMMENT") {
      return { operation: "ADD_EVIDENCE_COMMENT", ...base, change: { body: String((p["change"] as { body: string }).body) } };
    }
    const c = p["change"] as { blockerIssueId: string; blockerIssueKey: string };
    return {
      operation: "PROPOSE_BLOCKER",
      ...base,
      change: { blockerIssueId: c.blockerIssueId, blockerIssueKey: c.blockerIssueKey, linkType: "Blocks", marker: String(p["marker"]) },
    };
  }

  /**
   * Re-checks everything that could have changed since approval. Runs immediately before the write.
   * Returns a blocking reason, or null when the write may proceed.
   */
  private async revalidate(scope: Scope, action: Action): Promise<{ code: ActionErrorCode; reason: string } | null> {
    if (this.expired(action)) return { code: "EXPIRED", reason: "Approval has expired" };
    const finding = await this.repo.getFinding(scope, action.findingId);
    if (!finding || !ACTIVE_FINDING_STATUSES.includes(finding.finding.status)) {
      return { code: "FINDING_NOT_ACTIVE", reason: `Finding is ${finding?.finding.status ?? "missing"}` };
    }
    if (this.redetect) {
      const fresh = await this.redetect(scope, action.findingId);
      if (!fresh.stillActive) {
        return { code: "FINDING_NOT_ACTIVE", reason: fresh.reason ?? "fresh detection no longer produces this finding" };
      }
    }
    const issueId = String(action.payload["issueId"]);
    const target = await this.reader.readIssue(scope, issueId);
    if (!target) return { code: "TARGET_UNAVAILABLE", reason: "Target issue is missing or not accessible" };
    if (action.payload["operation"] === "PROPOSE_BLOCKER") {
      const c = action.payload["change"] as { blockerIssueId: string };
      const blocker = await this.reader.readIssue(scope, c.blockerIssueId);
      if (!blocker) return { code: "TARGET_UNAVAILABLE", reason: "Blocker issue is missing or not accessible" };
      if (blocker.statusCategory === "DONE") return { code: "TARGET_UNAVAILABLE", reason: "Blocker issue is already Done" };
      if (target.statusCategory === "DONE") return { code: "TARGET_UNAVAILABLE", reason: "Target issue is already Done" };
    }
    const snapshots = (action.payload["evidenceSnapshots"] ?? []) as SnapshotEvidence[];
    for (const snap of snapshots) {
      const current = await this.reader.readRecordUpdatedAt(scope, snap.sourceId);
      if (!current) return { code: "STALE_EVIDENCE", reason: `Evidence source ${snap.sourceId} is missing or no longer accessible` };
      if (current.toISOString() !== snap.sourceUpdatedAt) {
        return { code: "STALE_EVIDENCE", reason: `Evidence source ${snap.sourceId} changed after the proposal was created` };
      }
    }
    return null;
  }

  /**
   * Executes an approved action. Exactly one write is attempted per approved action. A timeout is
   * recorded as UNKNOWN and is never retried automatically: call reconcile() to find out what happened.
   */
  async execute(scope: Scope, actor: Actor | undefined, actionId: string): Promise<Action> {
    const actorId = this.requireActor(actor);
    const action = await this.loadAction(scope, actionId);
    if (!this.policy.canExecute(scope, actorId)) {
      await this.audit(scope, actorId, "EXECUTION_DENIED", "DENIED", action.targetId, { actionId });
      throw new ActionError("Not permitted to execute actions in this workspace", "FORBIDDEN");
    }
    if (action.approvalStatus !== "APPROVED") {
      const isDuplicate = action.approvalStatus === "EXECUTING" || action.approvalStatus === "EXECUTED";
      await this.audit(scope, actorId, isDuplicate ? "EXECUTION_DUPLICATE" : "EXECUTION_BLOCKED", "REJECTED", action.targetId, {
        actionId,
        reason: `status ${action.approvalStatus}`,
      });
      throw new ActionError(`Action is ${action.approvalStatus}; it cannot be executed`, isDuplicate ? "DUPLICATE" : "INVALID_STATE");
    }

    // Claim the action atomically. Only one caller can move APPROVED -> EXECUTING.
    const claimed = await this.repo.transitionAction(scope, actionId, "APPROVED", "EXECUTING");
    if (!claimed) {
      await this.audit(scope, actorId, "EXECUTION_DUPLICATE", "REJECTED", action.targetId, { actionId });
      throw new ActionError("Action is already being executed", "DUPLICATE");
    }

    const blocked = await this.revalidate(scope, action);
    if (blocked) {
      await this.repo.transitionAction(scope, actionId, "EXECUTING", "FAILED", { executionResult: `blocked: ${blocked.reason}` });
      await this.audit(scope, actorId, "EXECUTION_BLOCKED", "REJECTED", action.targetId, {
        actionId,
        reason: blocked.reason,
        code: blocked.code,
      });
      throw new ActionError(blocked.reason, blocked.code);
    }

    await this.audit(scope, actorId, "EXECUTION_ATTEMPTED", "SUCCESS", action.targetId, {
      actionId,
      operation: action.payload["operation"],
      issueKey: action.payload["issueKey"],
    });
    const op = this.buildOperation(action);
    try {
      const { ref } = await this.writer.apply(op);
      await this.repo.transitionAction(scope, actionId, "EXECUTING", "EXECUTED", {
        executedAt: this.clock(),
        executionResult: `ref:${ref}`,
      });
      await this.audit(scope, actorId, "EXECUTION_SUCCESS", "SUCCESS", action.targetId, { actionId, ref, issueKey: op.issueKey });
    } catch (err) {
      if (err instanceof WriteRejectedError) {
        await this.repo.transitionAction(scope, actionId, "EXECUTING", "FAILED", { executionResult: `rejected by source: ${err.message}` });
        await this.audit(scope, actorId, "EXECUTION_FAILED", "FAILURE", action.targetId, { actionId, reason: err.message });
        throw new ActionError(`Source rejected the write: ${err.message}`, "WRITE_FAILED");
      }
      const reason = err instanceof Error ? err.message : String(err);
      await this.repo.transitionAction(scope, actionId, "EXECUTING", "UNKNOWN", { executionResult: `outcome unknown: ${reason}` });
      await this.audit(scope, actorId, "EXECUTION_UNKNOWN", "FAILURE", action.targetId, { actionId, reason });
      throw new ActionError("Write outcome is unknown; reconcile before any retry", "OUTCOME_UNKNOWN");
    }
    return (await this.repo.getAction(scope, actionId)) ?? action;
  }

  /**
   * Run on startup. An action left in EXECUTING was claimed before the process stopped, so Jira may or
   * may not have received the write. Such actions become UNKNOWN and must be reconciled. Never re-executed.
   */
  async recoverInterrupted(scope: Scope): Promise<Action[]> {
    const stuck = await this.repo.listActions(scope, { approvalStatus: "EXECUTING" });
    const recovered: Action[] = [];
    for (const action of stuck) {
      const moved = await this.repo.transitionAction(scope, action.id, "EXECUTING", "UNKNOWN", {
        executionResult: "interrupted: process stopped before the outcome was recorded",
      });
      if (!moved) continue;
      await this.audit(scope, "system", "EXECUTION_INTERRUPTED", "FAILURE", action.targetId, { actionId: action.id });
      recovered.push((await this.repo.getAction(scope, action.id)) ?? action);
    }
    return recovered;
  }

  /**
   * Determines whether an UNKNOWN write reached Jira. Never re-sends the write. If it did not
   * apply, the action is FAILED and a new proposal is required.
   */
  async reconcile(scope: Scope, actor: Actor | undefined, actionId: string): Promise<Action> {
    const actorId = this.requireActor(actor);
    const action = await this.loadAction(scope, actionId);
    if (!this.policy.canExecute(scope, actorId)) {
      await this.audit(scope, actorId, "RECONCILE_DENIED", "DENIED", action.targetId, { actionId });
      throw new ActionError("Not permitted to reconcile actions in this workspace", "FORBIDDEN");
    }
    if (action.approvalStatus !== "UNKNOWN") {
      throw new ActionError(`Only UNKNOWN actions are reconciled; this one is ${action.approvalStatus}`, "INVALID_STATE");
    }
    const found = await this.writer.findApplied(this.buildOperation(action));
    if (found) {
      await this.repo.transitionAction(scope, actionId, "UNKNOWN", "EXECUTED", {
        executedAt: this.clock(),
        executionResult: `reconciled ref:${found.ref}`,
      });
      await this.audit(scope, actorId, "RECONCILED_APPLIED", "SUCCESS", action.targetId, { actionId, ref: found.ref });
    } else {
      await this.repo.transitionAction(scope, actionId, "UNKNOWN", "FAILED", {
        executionResult: "reconciled: write was not applied; new proposal required",
      });
      await this.audit(scope, actorId, "RECONCILED_NOT_APPLIED", "FAILURE", action.targetId, { actionId });
    }
    return (await this.repo.getAction(scope, actionId)) ?? action;
  }
}
