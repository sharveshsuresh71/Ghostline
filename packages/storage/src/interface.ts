import type {
  Action,
  ApprovalStatus,
  AuditEvent,
  DetectorType,
  Evidence,
  Finding,
  FindingStatus,
  Platform,
  Relationship,
  Workspace,
} from "@ghostline/core";

/**
 * Every data operation is scoped to exactly one workspace. Implementations must never return
 * or modify records belonging to another workspace.
 */
export interface Scope {
  readonly workspaceId: string;
}

export class StorageError extends Error {
  constructor(
    message: string,
    public readonly code: StorageErrorCode,
  ) {
    super(message);
    this.name = "StorageError";
  }
}

export type StorageErrorCode =
  | "CROSS_WORKSPACE_WRITE"
  | "DUPLICATE_IDEMPOTENCY_KEY"
  | "NOT_FOUND"
  | "MIGRATION_FAILED"
  | "SCHEMA_TOO_NEW"
  | "INVALID_RECORD"
  | "APPEND_ONLY";

export interface FindingFilter {
  status?: FindingStatus;
  detectorType?: DetectorType;
}

export interface FindingWithEvidence {
  finding: Finding;
  evidence: Evidence[];
}

export interface ActionFilter {
  findingId?: string;
  approvalStatus?: ApprovalStatus;
}

export interface AuditFilter {
  targetId?: string;
  actionType?: string;
}

export interface WorkspaceRecordInput {
  id: string;
  name: string;
  platform: Platform;
  installationId: string;
  createdAt: Date;
}

export interface ActionCreateResult {
  action: Action;
  /** False when an action with the same idempotency key already existed. Nothing was written. */
  created: boolean;
}

/** Storage contract shared by SQLite (local and self-hosted) and Forge SQL (Atlassian). */
export interface StorageRepository {
  /** Creates the workspace for an installation, or returns the existing one. One installation maps to one workspace. */
  ensureWorkspace(input: WorkspaceRecordInput): Promise<Workspace>;
  getWorkspaceByInstallation(installationId: string): Promise<Workspace | null>;

  /** Writes a finding and its complete evidence set. Idempotent: the same content produces no change. */
  upsertFinding(scope: Scope, finding: Finding, evidence: Evidence[]): Promise<void>;
  getFinding(scope: Scope, id: string): Promise<FindingWithEvidence | null>;
  listFindings(scope: Scope, filter?: FindingFilter): Promise<Finding[]>;
  updateFindingStatus(scope: Scope, id: string, status: FindingStatus, updatedAt: Date): Promise<boolean>;
  deleteFinding(scope: Scope, id: string): Promise<boolean>;

  upsertRelationship(scope: Scope, relationship: Relationship): Promise<void>;
  listRelationships(scope: Scope): Promise<Relationship[]>;
  deleteRelationship(scope: Scope, id: string): Promise<boolean>;

  /** Creates an action proposal. An existing idempotency key returns the existing action and writes nothing. */
  createAction(scope: Scope, action: Action): Promise<ActionCreateResult>;
  getAction(scope: Scope, id: string): Promise<Action | null>;
  updateAction(
    scope: Scope,
    id: string,
    patch: Partial<Pick<Action, "approvalStatus" | "approvedBy" | "executedAt" | "executionResult">>,
  ): Promise<boolean>;
  listActions(scope: Scope, filter?: ActionFilter): Promise<Action[]>;
  /**
   * Atomic compare-and-set: changes approval state only if it is currently `from`.
   * Returns false when another caller already moved the action. This is the only way to claim an action.
   */
  transitionAction(
    scope: Scope,
    id: string,
    from: ApprovalStatus,
    to: ApprovalStatus,
    patch?: Partial<Pick<Action, "approvedBy" | "executedAt" | "executionResult">>,
  ): Promise<boolean>;

  /** Appends an audit event. Audit events cannot be updated or deleted through this interface. */
  appendAudit(scope: Scope, event: AuditEvent): Promise<void>;
  listAudit(scope: Scope, filter?: AuditFilter): Promise<AuditEvent[]>;

  schemaVersion(): Promise<number>;
  close(): Promise<void>;
}
