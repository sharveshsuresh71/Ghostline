import {
  ActionSchema,
  AuditEventSchema,
  EvidenceSchema,
  FindingSchema,
  RelationshipSchema,
  WorkspaceSchema,
  canTransition,
  type Action,
  type AuditEvent,
  type Evidence,
  type Finding,
  type FindingStatus,
  type Relationship,
  type Workspace,
  type ApprovalStatus,
} from "@ghostline/core";
import {
  StorageError,
  type ActionCreateResult,
  type ActionFilter,
  type AuditFilter,
  type FindingFilter,
  type FindingWithEvidence,
  type Scope,
  type StorageRepository,
  type WorkspaceRecordInput,
} from "./interface.js";
import { currentSchemaVersion, runMigrations, type Migration, type MigrationReport } from "./migrations.js";
import type { SqlClient } from "./sql-client.js";

interface FindingRow {
  id: string;
  workspace_id: string;
  detector_type: string;
  rule_id: string;
  rule_version: number;
  severity: string;
  status: string;
  summary: string;
  explanation: string;
  confidence: string;
  created_at: number;
  updated_at: number;
  last_verified_at: number | null;
}
interface EvidenceRow {
  id: string;
  finding_id: string;
  workspace_id: string;
  source_type: string;
  source_id: string;
  source_url: string | null;
  excerpt: string | null;
  location_field: string | null;
  location_start: number | null;
  location_end: number | null;
  truncated: number;
  source_updated_at: number | null;
  captured_at: number;
}
interface RelationshipRow {
  id: string;
  workspace_id: string;
  source_node_id: string;
  target_node_id: string;
  relationship_type: string;
  source_platform: string;
  evidence_reference: string;
}
interface ActionRow {
  id: string;
  workspace_id: string;
  finding_id: string;
  action_type: string;
  target_id: string;
  payload: string;
  approval_status: string;
  approved_by: string | null;
  executed_at: number | null;
  execution_result: string | null;
  idempotency_key: string;
}
interface AuditRow {
  id: string;
  workspace_id: string;
  actor_id: string;
  action_type: string;
  target_id: string;
  timestamp: number;
  outcome: string;
  metadata: string;
}
interface WorkspaceRow {
  id: string;
  name: string;
  platform: string;
  installation_id: string;
  created_at: number;
}

const ms = (d: Date): number => d.getTime();
const fromMs = (n: number): Date => new Date(Number(n));
const optMs = (d: Date | undefined): number | null => (d === undefined ? null : d.getTime());

function invalid(record: string, err: unknown): StorageError {
  const reason = err instanceof Error ? err.message : String(err);
  return new StorageError(`Invalid ${record} record: ${reason}`, "INVALID_RECORD");
}

function assertSameWorkspace(scope: Scope, recordWorkspaceId: string, record: string): void {
  if (recordWorkspaceId !== scope.workspaceId) {
    throw new StorageError(`${record} belongs to a different workspace and cannot be written in this scope`, "CROSS_WORKSPACE_WRITE");
  }
}

function findingFromRow(r: FindingRow): Finding {
  return FindingSchema.parse({
    id: r.id,
    workspaceId: r.workspace_id,
    detectorType: r.detector_type,
    ruleId: r.rule_id,
    ruleVersion: Number(r.rule_version),
    severity: r.severity,
    status: r.status,
    summary: r.summary,
    explanation: r.explanation,
    confidence: r.confidence,
    createdAt: fromMs(r.created_at),
    updatedAt: fromMs(r.updated_at),
    ...(r.last_verified_at !== null ? { lastVerifiedAt: fromMs(r.last_verified_at) } : {}),
  });
}

/** Rebuilds exactly the evidence that was stored: offsets, truncation flag, URL and timestamps unchanged. */
function evidenceFromRow(r: EvidenceRow): Evidence {
  const location =
    r.location_field !== null && r.location_start !== null && r.location_end !== null
      ? { field: r.location_field, start: Number(r.location_start), end: Number(r.location_end) }
      : undefined;
  return EvidenceSchema.parse({
    id: r.id,
    findingId: r.finding_id,
    sourceType: r.source_type,
    sourceId: r.source_id,
    ...(r.source_url !== null ? { sourceUrl: r.source_url } : {}),
    ...(r.excerpt !== null ? { excerpt: r.excerpt } : {}),
    ...(location !== undefined ? { location } : {}),
    ...(r.truncated === 1 ? { truncated: true } : {}),
    ...(r.source_updated_at !== null ? { sourceUpdatedAt: fromMs(r.source_updated_at) } : {}),
    capturedAt: fromMs(r.captured_at),
  });
}

function relationshipFromRow(r: RelationshipRow): Relationship {
  return RelationshipSchema.parse({
    id: r.id,
    sourceNodeId: r.source_node_id,
    targetNodeId: r.target_node_id,
    relationshipType: r.relationship_type,
    sourcePlatform: r.source_platform,
    evidenceReference: r.evidence_reference,
  });
}

function actionFromRow(r: ActionRow): Action {
  return ActionSchema.parse({
    id: r.id,
    findingId: r.finding_id,
    actionType: r.action_type,
    targetId: r.target_id,
    payload: JSON.parse(r.payload) as Record<string, unknown>,
    approvalStatus: r.approval_status,
    ...(r.approved_by !== null ? { approvedBy: r.approved_by } : {}),
    ...(r.executed_at !== null ? { executedAt: fromMs(r.executed_at) } : {}),
    ...(r.execution_result !== null ? { executionResult: r.execution_result } : {}),
    idempotencyKey: r.idempotency_key,
  });
}

function auditFromRow(r: AuditRow): AuditEvent {
  return AuditEventSchema.parse({
    id: r.id,
    workspaceId: r.workspace_id,
    actorId: r.actor_id,
    actionType: r.action_type,
    targetId: r.target_id,
    timestamp: fromMs(r.timestamp),
    outcome: r.outcome,
    metadata: JSON.parse(r.metadata) as Record<string, unknown>,
  });
}

function workspaceFromRow(r: WorkspaceRow): Workspace {
  return WorkspaceSchema.parse({
    id: r.id,
    name: r.name,
    platform: r.platform,
    installationId: r.installation_id,
    createdAt: fromMs(r.created_at),
  });
}

/**
 * Storage repository shared by every database. All data access is scoped to one workspace.
 * Multi-statement writes run inside a transaction.
 */
export class SqlRepository implements StorageRepository {
  constructor(private readonly client: SqlClient) {}

  /** Applies pending migrations. Safe to call on every start. */
  migrate(migrations?: readonly Migration[]): Promise<MigrationReport> {
    return runMigrations(this.client, migrations);
  }

  schemaVersion(): Promise<number> {
    return currentSchemaVersion(this.client);
  }

  close(): Promise<void> {
    return this.client.close();
  }

  async ensureWorkspace(input: WorkspaceRecordInput): Promise<Workspace> {
    const record = (() => {
      try {
        return WorkspaceSchema.parse({ ...input });
      } catch (err) {
        throw invalid("workspace", err);
      }
    })();
    return this.client.transaction(async (tx) => {
      const existing = await tx.query<WorkspaceRow>("SELECT * FROM workspaces WHERE installation_id = ?", [record.installationId]);
      const row = existing[0];
      if (row) return workspaceFromRow(row);
      await tx.run("INSERT INTO workspaces (id, name, platform, installation_id, created_at) VALUES (?, ?, ?, ?, ?)", [
        record.id,
        record.name,
        record.platform,
        record.installationId,
        ms(record.createdAt),
      ]);
      return record;
    });
  }

  async getWorkspaceByInstallation(installationId: string): Promise<Workspace | null> {
    const rows = await this.client.query<WorkspaceRow>("SELECT * FROM workspaces WHERE installation_id = ?", [installationId]);
    return rows[0] ? workspaceFromRow(rows[0]) : null;
  }

  async upsertFinding(scope: Scope, finding: Finding, evidence: Evidence[]): Promise<void> {
    let f: Finding;
    try {
      f = FindingSchema.parse(finding);
    } catch (err) {
      throw invalid("finding", err);
    }
    assertSameWorkspace(scope, f.workspaceId, "Finding");
    for (const ev of evidence) {
      try {
        EvidenceSchema.parse(ev);
      } catch (err) {
        throw invalid("evidence", err);
      }
      if (ev.findingId !== f.id) throw new StorageError(`Evidence ${ev.id} does not reference finding ${f.id}`, "INVALID_RECORD");
    }
    await this.client.transaction(async (tx) => {
      const existing = await tx.query<{ workspace_id: string }>("SELECT workspace_id FROM findings WHERE id = ?", [f.id]);
      if (existing[0] && existing[0].workspace_id !== scope.workspaceId) {
        throw new StorageError("Finding id is in use by another workspace", "CROSS_WORKSPACE_WRITE");
      }
      const params = [
        f.workspaceId,
        f.detectorType,
        f.ruleId,
        f.ruleVersion,
        f.severity,
        f.status,
        f.summary,
        f.explanation,
        f.confidence,
        ms(f.createdAt),
        ms(f.updatedAt),
        optMs(f.lastVerifiedAt) ?? null,
      ];
      if (existing[0]) {
        await tx.run(
          `UPDATE findings SET workspace_id=?, detector_type=?, rule_id=?, rule_version=?, severity=?, status=?,
             summary=?, explanation=?, confidence=?, created_at=?, updated_at=?, last_verified_at=?
           WHERE id = ? AND workspace_id = ?`,
          [...params, f.id, scope.workspaceId],
        );
      } else {
        await tx.run(
          `INSERT INTO findings (workspace_id, detector_type, rule_id, rule_version, severity, status, summary,
             explanation, confidence, created_at, updated_at, last_verified_at, id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [...params, f.id],
        );
      }
      // The evidence set is replaced as a whole, so re-writing the same finding never duplicates evidence.
      await tx.run("DELETE FROM evidence WHERE finding_id = ? AND workspace_id = ?", [f.id, scope.workspaceId]);
      for (const ev of [...evidence].sort((a, b) => a.id.localeCompare(b.id))) {
        await tx.run(
          `INSERT INTO evidence (id, finding_id, workspace_id, source_type, source_id, source_url, excerpt,
             location_field, location_start, location_end, truncated, source_updated_at, captured_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            ev.id,
            f.id,
            scope.workspaceId,
            ev.sourceType,
            ev.sourceId,
            ev.sourceUrl ?? null,
            ev.excerpt ?? null,
            ev.location?.field ?? null,
            ev.location?.start ?? null,
            ev.location?.end ?? null,
            ev.truncated === true ? 1 : 0,
            optMs(ev.sourceUpdatedAt) ?? null,
            ms(ev.capturedAt),
          ],
        );
      }
    });
  }

  async getFinding(scope: Scope, id: string): Promise<FindingWithEvidence | null> {
    const rows = await this.client.query<FindingRow>("SELECT * FROM findings WHERE id = ? AND workspace_id = ?", [id, scope.workspaceId]);
    const row = rows[0];
    if (!row) return null;
    const ev = await this.client.query<EvidenceRow>("SELECT * FROM evidence WHERE finding_id = ? AND workspace_id = ? ORDER BY id", [
      id,
      scope.workspaceId,
    ]);
    return { finding: findingFromRow(row), evidence: ev.map(evidenceFromRow) };
  }

  async listFindings(scope: Scope, filter: FindingFilter = {}): Promise<Finding[]> {
    const where = ["workspace_id = ?"];
    const params: string[] = [scope.workspaceId];
    if (filter.status !== undefined) {
      where.push("status = ?");
      params.push(filter.status);
    }
    if (filter.detectorType !== undefined) {
      where.push("detector_type = ?");
      params.push(filter.detectorType);
    }
    const rows = await this.client.query<FindingRow>(`SELECT * FROM findings WHERE ${where.join(" AND ")} ORDER BY id`, params);
    return rows.map(findingFromRow);
  }

  async updateFindingStatus(scope: Scope, id: string, status: FindingStatus, updatedAt: Date): Promise<boolean> {
    return this.client.transaction(async (tx) => {
      const rows = await tx.query<{ status: string }>("SELECT status FROM findings WHERE id = ? AND workspace_id = ?", [
        id,
        scope.workspaceId,
      ]);
      const current = rows[0];
      if (!current) return false;
      if (current.status === status) return true; // idempotent no-op
      if (!canTransition(current.status as FindingStatus, status)) {
        throw new StorageError(`Invalid finding status transition: ${current.status} -> ${status}`, "INVALID_RECORD");
      }
      const result = await tx.run("UPDATE findings SET status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?", [
        status,
        ms(updatedAt),
        id,
        scope.workspaceId,
      ]);
      return result.changes > 0;
    });
  }

  async deleteFinding(scope: Scope, id: string): Promise<boolean> {
    return this.client.transaction(async (tx) => {
      await tx.run("DELETE FROM evidence WHERE finding_id = ? AND workspace_id = ?", [id, scope.workspaceId]);
      const result = await tx.run("DELETE FROM findings WHERE id = ? AND workspace_id = ?", [id, scope.workspaceId]);
      return result.changes > 0;
    });
  }

  async upsertRelationship(scope: Scope, relationship: Relationship): Promise<void> {
    let r: Relationship;
    try {
      r = RelationshipSchema.parse(relationship);
    } catch (err) {
      throw invalid("relationship", err);
    }
    const workspaceOfRecord = scope.workspaceId; // relationships carry no workspace field of their own
    await this.client.transaction(async (tx) => {
      const existing = await tx.query<{ workspace_id: string }>("SELECT workspace_id FROM relationships WHERE id = ?", [r.id]);
      if (existing[0] && existing[0].workspace_id !== workspaceOfRecord) {
        throw new StorageError("Relationship id is in use by another workspace", "CROSS_WORKSPACE_WRITE");
      }
      const params = [r.sourceNodeId, r.targetNodeId, r.relationshipType, r.sourcePlatform, r.evidenceReference];
      if (existing[0]) {
        await tx.run(
          `UPDATE relationships SET source_node_id=?, target_node_id=?, relationship_type=?, source_platform=?, evidence_reference=?
           WHERE id = ? AND workspace_id = ?`,
          [...params, r.id, workspaceOfRecord],
        );
      } else {
        await tx.run(
          `INSERT INTO relationships (id, workspace_id, source_node_id, target_node_id, relationship_type, source_platform, evidence_reference)
           VALUES (?,?,?,?,?,?,?)`,
          [r.id, workspaceOfRecord, ...params],
        );
      }
    });
  }

  async listRelationships(scope: Scope): Promise<Relationship[]> {
    const rows = await this.client.query<RelationshipRow>("SELECT * FROM relationships WHERE workspace_id = ? ORDER BY id", [
      scope.workspaceId,
    ]);
    return rows.map(relationshipFromRow);
  }

  async deleteRelationship(scope: Scope, id: string): Promise<boolean> {
    const result = await this.client.run("DELETE FROM relationships WHERE id = ? AND workspace_id = ?", [id, scope.workspaceId]);
    return result.changes > 0;
  }

  async createAction(scope: Scope, action: Action): Promise<ActionCreateResult> {
    let a: Action;
    try {
      a = ActionSchema.parse(action);
    } catch (err) {
      throw invalid("action", err);
    }
    return this.client.transaction(async (tx) => {
      const existing = await tx.query<ActionRow>("SELECT * FROM actions WHERE workspace_id = ? AND idempotency_key = ?", [
        scope.workspaceId,
        a.idempotencyKey,
      ]);
      if (existing[0]) return { action: actionFromRow(existing[0]), created: false };

      // The finding must exist in this workspace. An action can never point across workspaces.
      const finding = await tx.query<{ id: string }>("SELECT id FROM findings WHERE id = ? AND workspace_id = ?", [
        a.findingId,
        scope.workspaceId,
      ]);
      if (!finding[0]) throw new StorageError("Finding for this action was not found in this workspace", "NOT_FOUND");

      await tx.run(
        `INSERT INTO actions (id, workspace_id, finding_id, action_type, target_id, payload, approval_status,
           approved_by, executed_at, execution_result, idempotency_key)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [
          a.id,
          scope.workspaceId,
          a.findingId,
          a.actionType,
          a.targetId,
          JSON.stringify(a.payload),
          a.approvalStatus,
          a.approvedBy ?? null,
          optMs(a.executedAt) ?? null,
          a.executionResult ?? null,
          a.idempotencyKey,
        ],
      );
      return { action: a, created: true };
    });
  }

  async getAction(scope: Scope, id: string): Promise<Action | null> {
    const rows = await this.client.query<ActionRow>("SELECT * FROM actions WHERE id = ? AND workspace_id = ?", [id, scope.workspaceId]);
    return rows[0] ? actionFromRow(rows[0]) : null;
  }

  async updateAction(
    scope: Scope,
    id: string,
    patch: Partial<Pick<Action, "approvalStatus" | "approvedBy" | "executedAt" | "executionResult">>,
  ): Promise<boolean> {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    if (patch.approvalStatus !== undefined) {
      sets.push("approval_status = ?");
      params.push(patch.approvalStatus);
    }
    if (patch.approvedBy !== undefined) {
      sets.push("approved_by = ?");
      params.push(patch.approvedBy);
    }
    if (patch.executedAt !== undefined) {
      sets.push("executed_at = ?");
      params.push(ms(patch.executedAt));
    }
    if (patch.executionResult !== undefined) {
      sets.push("execution_result = ?");
      params.push(patch.executionResult);
    }
    if (sets.length === 0) return (await this.getAction(scope, id)) !== null;
    const result = await this.client.run(`UPDATE actions SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [
      ...params,
      id,
      scope.workspaceId,
    ]);
    return result.changes > 0;
  }

  async transitionAction(
    scope: Scope,
    id: string,
    from: ApprovalStatus,
    to: ApprovalStatus,
    patch: Partial<Pick<Action, "approvedBy" | "executedAt" | "executionResult">> = {},
  ): Promise<boolean> {
    const sets = ["approval_status = ?"];
    const params: (string | number | null)[] = [to];
    if (patch.approvedBy !== undefined) {
      sets.push("approved_by = ?");
      params.push(patch.approvedBy);
    }
    if (patch.executedAt !== undefined) {
      sets.push("executed_at = ?");
      params.push(ms(patch.executedAt));
    }
    if (patch.executionResult !== undefined) {
      sets.push("execution_result = ?");
      params.push(patch.executionResult);
    }
    const result = await this.client.run(
      `UPDATE actions SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ? AND approval_status = ?`,
      [...params, id, scope.workspaceId, from],
    );
    return result.changes > 0;
  }

  async listActions(scope: Scope, filter: ActionFilter = {}): Promise<Action[]> {
    const where = ["workspace_id = ?"];
    const params: string[] = [scope.workspaceId];
    if (filter.findingId !== undefined) {
      where.push("finding_id = ?");
      params.push(filter.findingId);
    }
    if (filter.approvalStatus !== undefined) {
      where.push("approval_status = ?");
      params.push(filter.approvalStatus);
    }
    const rows = await this.client.query<ActionRow>(`SELECT * FROM actions WHERE ${where.join(" AND ")} ORDER BY id`, params);
    return rows.map(actionFromRow);
  }

  async appendAudit(scope: Scope, event: AuditEvent): Promise<void> {
    let e: AuditEvent;
    try {
      e = AuditEventSchema.parse(event);
    } catch (err) {
      throw invalid("audit event", err);
    }
    assertSameWorkspace(scope, e.workspaceId, "Audit event");
    await this.client.run(
      `INSERT INTO audit_events (id, workspace_id, actor_id, action_type, target_id, timestamp, outcome, metadata)
       VALUES (?,?,?,?,?,?,?,?)`,
      [e.id, e.workspaceId, e.actorId, e.actionType, e.targetId, ms(e.timestamp), e.outcome, JSON.stringify(e.metadata)],
    );
  }

  async listAudit(scope: Scope, filter: AuditFilter = {}): Promise<AuditEvent[]> {
    const where = ["workspace_id = ?"];
    const params: string[] = [scope.workspaceId];
    if (filter.targetId !== undefined) {
      where.push("target_id = ?");
      params.push(filter.targetId);
    }
    if (filter.actionType !== undefined) {
      where.push("action_type = ?");
      params.push(filter.actionType);
    }
    const rows = await this.client.query<AuditRow>(
      `SELECT * FROM audit_events WHERE ${where.join(" AND ")} ORDER BY timestamp, id`,
      params,
    );
    return rows.map(auditFromRow);
  }
}
