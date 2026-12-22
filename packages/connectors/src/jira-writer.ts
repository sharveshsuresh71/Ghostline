import type { ExactOperation, JiraWriter } from "@ghostline/actions";
import { WriteRejectedError, WriteTimeoutError } from "@ghostline/actions";
import { ConnectorError } from "./errors.js";
import type { JiraClient, JiraIssue } from "./jira.js";

type LinkOp = Extract<ExactOperation, { operation: "PROPOSE_BLOCKER" }>;
type LinkState = { kind: "EXISTS"; ref: string } | { kind: "REVERSE" } | { kind: "ABSENT" };

/**
 * Writes approved operations to Jira. Before any write it reads the current state, so that:
 *  - an existing identical comment or link is never duplicated;
 *  - a link is never created when its endpoints no longer match the approved identities;
 *  - a link is never created in the reverse direction of an existing one (that would form a cycle).
 *
 * Errors are classified so that the action service knows whether a write definitely did not happen
 * (WriteRejectedError) or may have happened (WriteTimeoutError, which leads to reconciliation).
 */
export class JiraActionWriter implements JiraWriter {
  constructor(private readonly jira: JiraClient) {}

  private async guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof WriteRejectedError || err instanceof WriteTimeoutError) throw err;
      if (err instanceof ConnectorError && err.definitelyNotApplied) throw new WriteRejectedError(err.message);
      throw new WriteTimeoutError(err instanceof Error ? err.message : "outcome unknown");
    }
  }

  async apply(op: ExactOperation): Promise<{ ref: string }> {
    return this.guarded(async () => {
      if (op.operation === "ADD_EVIDENCE_COMMENT") {
        const prior = await this.findApplied(op);
        if (prior) return prior;
        const id = await this.jira.createComment(op.issueKey, op.change.body);
        return { ref: `comment:${id}` };
      }
      const state = await this.linkState(op);
      if (state.kind === "EXISTS") return { ref: state.ref };
      if (state.kind === "REVERSE") {
        throw new WriteRejectedError("the target already blocks this issue; a reverse link would form a cycle");
      }
      await this.jira.createIssueLink(op.change.blockerIssueKey, op.issueKey);
      return { ref: `link:${op.change.blockerIssueKey}->${op.issueKey}` };
    });
  }

  /** Reconciliation: did a previous request for this operation succeed? Read-only. */
  async findApplied(op: ExactOperation): Promise<{ ref: string } | null> {
    if (op.operation === "ADD_EVIDENCE_COMMENT") {
      const comments = await this.jira.listComments(op.issueKey);
      if (comments === null) throw new WriteRejectedError("target issue is not accessible");
      const hit = comments.find((c) => c.text.includes(op.idempotencyMarker));
      return hit ? { ref: `comment:${hit.id}` } : null;
    }
    const state = await this.linkState(op);
    return state.kind === "EXISTS" ? { ref: state.ref } : null;
  }

  /**
   * Verifies the endpoint pair against live Jira data before deciding anything about a link.
   * Endpoint identity (id and key) must match what was approved.
   */
  private async linkState(op: LinkOp): Promise<LinkState> {
    const target: JiraIssue | null = await this.jira.getIssue(op.issueKey);
    const blocker: JiraIssue | null = await this.jira.getIssue(op.change.blockerIssueKey);
    if (!target || !blocker) throw new WriteRejectedError("an endpoint is missing or not accessible");
    if (target.id !== op.issueId || blocker.id !== op.change.blockerIssueId) {
      throw new WriteRejectedError("endpoint identity changed since approval");
    }
    if (target.links === undefined) {
      // Refuse rather than assume "no links": creating a duplicate link is the failure we are guarding against.
      throw new WriteRejectedError("link data was not returned; refusing to create a link without verifying it");
    }
    const blocks = target.links.filter((l) => l.typeName === "Blocks");
    // On the target: an INWARD Blocks link whose other issue is the blocker means "target is blocked by blocker".
    if (blocks.some((l) => l.direction === "INWARD" && l.otherIssueId === blocker.id)) {
      return { kind: "EXISTS", ref: `link:${blocker.key}->${target.key}` };
    }
    // An OUTWARD Blocks link to the blocker means the target already blocks it: reverse direction.
    if (blocks.some((l) => l.direction === "OUTWARD" && l.otherIssueId === blocker.id)) return { kind: "REVERSE" };
    return { kind: "ABSENT" };
  }
}
