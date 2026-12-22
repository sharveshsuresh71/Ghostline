import type { Scope } from "@ghostline/storage";

export type Role = "viewer" | "proposer" | "approver" | "executor" | "admin";

/** Decides who may do what inside one workspace. Evaluated on every operation, never cached across requests. */
export interface WorkspacePolicy {
  canPropose(scope: Scope, actorId: string): boolean;
  canApprove(scope: Scope, actorId: string): boolean;
  canExecute(scope: Scope, actorId: string): boolean;
  /** When true, the proposer may not approve or execute their own proposal. */
  readonly requireSeparation: boolean;
}

/** Membership-based policy. Membership is per workspace. Unknown workspaces and users have no rights. */
export class MembershipPolicy implements WorkspacePolicy {
  readonly requireSeparation: boolean;
  constructor(
    private readonly members: Readonly<Record<string, Readonly<Record<string, readonly Role[]>>>>,
    options: { requireSeparation?: boolean } = {},
  ) {
    this.requireSeparation = options.requireSeparation ?? true;
  }

  private has(scope: Scope, actorId: string, allowed: readonly Role[]): boolean {
    const roles = this.members[scope.workspaceId]?.[actorId];
    if (!roles) return false;
    return roles.includes("admin") || roles.some((r) => allowed.includes(r));
  }

  canPropose(scope: Scope, actorId: string): boolean {
    return this.has(scope, actorId, ["proposer"]);
  }
  canApprove(scope: Scope, actorId: string): boolean {
    return this.has(scope, actorId, ["approver"]);
  }
  canExecute(scope: Scope, actorId: string): boolean {
    return this.has(scope, actorId, ["executor"]);
  }
}
