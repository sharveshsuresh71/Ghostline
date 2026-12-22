import type { SqlClient, SqlDialect } from "./sql-client.js";
import { StorageError } from "./interface.js";

export interface Migration {
  version: number;
  name: string;
  /** DDL per dialect. Each statement is executed in order inside one transaction. */
  up: Record<SqlDialect, readonly string[]>;
}

const MIGRATIONS_TABLE = "schema_migrations";

/** v1: full initial schema. Column types are chosen so that both dialects store the same values. */
const V1_SQLITE: readonly string[] = [
  `CREATE TABLE workspaces (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     platform TEXT NOT NULL,
     installation_id TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE findings (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     detector_type TEXT NOT NULL,
     rule_id TEXT NOT NULL,
     rule_version INTEGER NOT NULL,
     severity TEXT NOT NULL,
     status TEXT NOT NULL,
     summary TEXT NOT NULL,
     explanation TEXT NOT NULL,
     confidence TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     last_verified_at INTEGER
   )`,
  "CREATE INDEX findings_workspace_status ON findings(workspace_id, status)",
  "CREATE INDEX findings_workspace_rule ON findings(workspace_id, rule_id)",
  `CREATE TABLE evidence (
     id TEXT PRIMARY KEY,
     finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     source_type TEXT NOT NULL,
     source_id TEXT NOT NULL,
     source_url TEXT,
     excerpt TEXT,
     location_field TEXT,
     location_start INTEGER,
     location_end INTEGER,
     truncated INTEGER NOT NULL DEFAULT 0,
     source_updated_at INTEGER,
     captured_at INTEGER NOT NULL
   )`,
  "CREATE INDEX evidence_finding ON evidence(finding_id)",
  "CREATE INDEX evidence_workspace_source ON evidence(workspace_id, source_id)",
  `CREATE TABLE relationships (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     source_node_id TEXT NOT NULL,
     target_node_id TEXT NOT NULL,
     relationship_type TEXT NOT NULL,
     source_platform TEXT NOT NULL,
     evidence_reference TEXT NOT NULL
   )`,
  "CREATE INDEX relationships_workspace ON relationships(workspace_id)",
  `CREATE TABLE actions (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     finding_id TEXT NOT NULL,
     action_type TEXT NOT NULL,
     target_id TEXT NOT NULL,
     payload TEXT NOT NULL,
     approval_status TEXT NOT NULL,
     approved_by TEXT,
     executed_at INTEGER,
     execution_result TEXT,
     idempotency_key TEXT NOT NULL,
     UNIQUE (workspace_id, idempotency_key)
   )`,
  "CREATE INDEX actions_workspace_finding ON actions(workspace_id, finding_id)",
  `CREATE TABLE audit_events (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     actor_id TEXT NOT NULL,
     action_type TEXT NOT NULL,
     target_id TEXT NOT NULL,
     timestamp INTEGER NOT NULL,
     outcome TEXT NOT NULL,
     metadata TEXT NOT NULL
   )`,
  `CREATE INDEX audit_workspace_time ON audit_events(workspace_id, "timestamp")`,
  // Audit history is append-only at the database level, not just in the repository API.
  `CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events
     BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END`,
  `CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events
     BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END`,
];

/**
 * MySQL-compatible DDL for Forge SQL (TiDB/MySQL). Keys are bounded VARCHARs because MySQL
 * cannot index unbounded TEXT. Append-only enforcement for audit events is in the repository
 * API only, because Forge SQL DDL does not guarantee trigger support.
 */
const V1_MYSQL: readonly string[] = [
  `CREATE TABLE workspaces (
     id VARCHAR(255) PRIMARY KEY,
     name VARCHAR(255) NOT NULL,
     platform VARCHAR(32) NOT NULL,
     installation_id VARCHAR(255) NOT NULL UNIQUE,
     created_at BIGINT NOT NULL
   )`,
  `CREATE TABLE findings (
     id VARCHAR(255) PRIMARY KEY,
     workspace_id VARCHAR(255) NOT NULL,
     detector_type VARCHAR(32) NOT NULL,
     rule_id VARCHAR(16) NOT NULL,
     rule_version INT NOT NULL,
     severity VARCHAR(16) NOT NULL,
     status VARCHAR(32) NOT NULL,
     summary TEXT NOT NULL,
     explanation TEXT NOT NULL,
     confidence VARCHAR(16) NOT NULL,
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL,
     last_verified_at BIGINT
   )`,
  "CREATE INDEX findings_workspace_status ON findings(workspace_id, status)",
  "CREATE INDEX findings_workspace_rule ON findings(workspace_id, rule_id)",
  `CREATE TABLE evidence (
     id VARCHAR(512) PRIMARY KEY,
     finding_id VARCHAR(255) NOT NULL,
     workspace_id VARCHAR(255) NOT NULL,
     source_type VARCHAR(32) NOT NULL,
     source_id VARCHAR(255) NOT NULL,
     source_url TEXT,
     excerpt TEXT,
     location_field VARCHAR(32),
     location_start INT,
     location_end INT,
     truncated INT NOT NULL DEFAULT 0,
     source_updated_at BIGINT,
     captured_at BIGINT NOT NULL
   )`,
  "CREATE INDEX evidence_finding ON evidence(finding_id)",
  "CREATE INDEX evidence_workspace_source ON evidence(workspace_id, source_id)",
  `CREATE TABLE relationships (
     id VARCHAR(255) PRIMARY KEY,
     workspace_id VARCHAR(255) NOT NULL,
     source_node_id VARCHAR(255) NOT NULL,
     target_node_id VARCHAR(255) NOT NULL,
     relationship_type VARCHAR(32) NOT NULL,
     source_platform VARCHAR(32) NOT NULL,
     evidence_reference VARCHAR(255) NOT NULL
   )`,
  "CREATE INDEX relationships_workspace ON relationships(workspace_id)",
  `CREATE TABLE actions (
     id VARCHAR(255) PRIMARY KEY,
     workspace_id VARCHAR(255) NOT NULL,
     finding_id VARCHAR(255) NOT NULL,
     action_type VARCHAR(64) NOT NULL,
     target_id VARCHAR(255) NOT NULL,
     payload TEXT NOT NULL,
     approval_status VARCHAR(32) NOT NULL,
     approved_by VARCHAR(255),
     executed_at BIGINT,
     execution_result TEXT,
     idempotency_key VARCHAR(255) NOT NULL,
     UNIQUE KEY actions_idempotency (workspace_id, idempotency_key)
   )`,
  "CREATE INDEX actions_workspace_finding ON actions(workspace_id, finding_id)",
  `CREATE TABLE audit_events (
     id VARCHAR(255) PRIMARY KEY,
     workspace_id VARCHAR(255) NOT NULL,
     actor_id VARCHAR(255) NOT NULL,
     action_type VARCHAR(64) NOT NULL,
     target_id VARCHAR(255) NOT NULL,
     timestamp BIGINT NOT NULL,
     outcome VARCHAR(32) NOT NULL,
     metadata TEXT NOT NULL
   )`,
  `CREATE INDEX audit_workspace_time ON audit_events(workspace_id, timestamp)`,
];

/**
 * PostgreSQL DDL. Transactional DDL means a failed migration rolls back completely.
 * Append-only audit is enforced by a trigger that raises on UPDATE and DELETE.
 */
const V1_POSTGRES: readonly string[] = [
  `CREATE TABLE workspaces (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     platform TEXT NOT NULL,
     installation_id TEXT NOT NULL UNIQUE,
     created_at BIGINT NOT NULL
   )`,
  `CREATE TABLE findings (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     detector_type TEXT NOT NULL,
     rule_id TEXT NOT NULL,
     rule_version INTEGER NOT NULL,
     severity TEXT NOT NULL,
     status TEXT NOT NULL,
     summary TEXT NOT NULL,
     explanation TEXT NOT NULL,
     confidence TEXT NOT NULL,
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL,
     last_verified_at BIGINT
   )`,
  "CREATE INDEX findings_workspace_status ON findings(workspace_id, status)",
  "CREATE INDEX findings_workspace_rule ON findings(workspace_id, rule_id)",
  `CREATE TABLE evidence (
     id TEXT PRIMARY KEY,
     finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     source_type TEXT NOT NULL,
     source_id TEXT NOT NULL,
     source_url TEXT,
     excerpt TEXT,
     location_field TEXT,
     location_start INTEGER,
     location_end INTEGER,
     truncated INTEGER NOT NULL DEFAULT 0,
     source_updated_at BIGINT,
     captured_at BIGINT NOT NULL
   )`,
  "CREATE INDEX evidence_finding ON evidence(finding_id)",
  "CREATE INDEX evidence_workspace_source ON evidence(workspace_id, source_id)",
  `CREATE TABLE relationships (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     source_node_id TEXT NOT NULL,
     target_node_id TEXT NOT NULL,
     relationship_type TEXT NOT NULL,
     source_platform TEXT NOT NULL,
     evidence_reference TEXT NOT NULL
   )`,
  "CREATE INDEX relationships_workspace ON relationships(workspace_id)",
  `CREATE TABLE actions (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     finding_id TEXT NOT NULL,
     action_type TEXT NOT NULL,
     target_id TEXT NOT NULL,
     payload TEXT NOT NULL,
     approval_status TEXT NOT NULL,
     approved_by TEXT,
     executed_at BIGINT,
     execution_result TEXT,
     idempotency_key TEXT NOT NULL,
     UNIQUE (workspace_id, idempotency_key)
   )`,
  "CREATE INDEX actions_workspace_finding ON actions(workspace_id, finding_id)",
  `CREATE TABLE audit_events (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     actor_id TEXT NOT NULL,
     action_type TEXT NOT NULL,
     target_id TEXT NOT NULL,
     "timestamp" BIGINT NOT NULL,
     outcome TEXT NOT NULL,
     metadata TEXT NOT NULL
   )`,
  `CREATE INDEX audit_workspace_time ON audit_events(workspace_id, "timestamp")`,
  `CREATE FUNCTION audit_events_append_only() RETURNS trigger AS $$
     BEGIN RAISE EXCEPTION 'audit_events is append-only'; END;
   $$ LANGUAGE plpgsql`,
  "CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_append_only()",
  "CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_append_only()",
];
/** v2: identity memberships, single-use OAuth state, and encrypted OAuth connection records. */
const V2_SQLITE: readonly string[] = [
  `CREATE TABLE memberships (
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     user_id TEXT NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('viewer','proposer','approver','executor','admin')),
     created_at BIGINT NOT NULL,
     PRIMARY KEY (workspace_id, user_id)
   )`,
  `CREATE TABLE oauth_states (
     state TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     user_id TEXT NOT NULL,
     code_verifier TEXT NOT NULL,
     redirect_uri TEXT NOT NULL,
     created_at BIGINT NOT NULL,
     expires_at BIGINT NOT NULL
   )`,
  `CREATE TABLE oauth_connections (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     provider TEXT NOT NULL,
     cloud_id TEXT NOT NULL,
     site_url TEXT NOT NULL,
     access_token_enc TEXT,
     refresh_token_enc TEXT,
     access_expires_at BIGINT,
     scopes TEXT NOT NULL,
     connected_by TEXT NOT NULL,
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL,
     revoked_at BIGINT,
     UNIQUE (workspace_id, provider, cloud_id)
   )`,
];

const V2_POSTGRES: readonly string[] = V2_SQLITE;

const V2_MYSQL: readonly string[] = [
  `CREATE TABLE memberships (
     workspace_id VARCHAR(255) NOT NULL,
     user_id VARCHAR(255) NOT NULL,
     role VARCHAR(32) NOT NULL,
     created_at BIGINT NOT NULL,
     PRIMARY KEY (workspace_id, user_id)
   )`,
  `CREATE TABLE oauth_states (
     state VARCHAR(255) PRIMARY KEY,
     workspace_id VARCHAR(255) NOT NULL,
     user_id VARCHAR(255) NOT NULL,
     code_verifier VARCHAR(255) NOT NULL,
     redirect_uri TEXT NOT NULL,
     created_at BIGINT NOT NULL,
     expires_at BIGINT NOT NULL
   )`,
  `CREATE TABLE oauth_connections (
     id VARCHAR(255) PRIMARY KEY,
     workspace_id VARCHAR(255) NOT NULL,
     provider VARCHAR(64) NOT NULL,
     cloud_id VARCHAR(255) NOT NULL,
     site_url TEXT NOT NULL,
     access_token_enc TEXT,
     refresh_token_enc TEXT,
     access_expires_at BIGINT,
     scopes TEXT NOT NULL,
     connected_by VARCHAR(255) NOT NULL,
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL,
     revoked_at BIGINT,
     UNIQUE KEY oauth_connections_unique (workspace_id, provider, cloud_id)
   )`,
];

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "initial_schema", up: { sqlite: V1_SQLITE, mysql: V1_MYSQL, postgres: V1_POSTGRES } },
  { version: 2, name: "identity_and_oauth", up: { sqlite: V2_SQLITE, mysql: V2_MYSQL, postgres: V2_POSTGRES } },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export interface MigrationReport {
  fromVersion: number;
  toVersion: number;
  applied: number[];
}

/**
 * Applies pending migrations in order. Each migration runs in its own transaction, so a failure
 * leaves the database at the last successfully applied version. A database newer than this code
 * is refused rather than risked.
 */
export async function runMigrations(client: SqlClient, migrations: readonly Migration[] = MIGRATIONS): Promise<MigrationReport> {
  await client.run(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (version INT PRIMARY KEY, name VARCHAR(255) NOT NULL, applied_at BIGINT NOT NULL)`,
  );
  const rows = await client.query<{ v: number | null }>(`SELECT MAX(version) AS v FROM ${MIGRATIONS_TABLE}`);
  const current = Number(rows[0]?.v ?? 0);
  const latest = migrations.reduce((max, m) => Math.max(max, m.version), 0);
  if (current > latest) {
    throw new StorageError(`Database schema version ${current} is newer than this build supports (${latest}).`, "SCHEMA_TOO_NEW");
  }

  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  const applied: number[] = [];
  for (const migration of ordered) {
    if (migration.version <= current) continue;
    try {
      await client.transaction(async (tx) => {
        for (const statement of migration.up[client.dialect]) await tx.run(statement);
        await tx.run(`INSERT INTO ${MIGRATIONS_TABLE} (version, name, applied_at) VALUES (?, ?, ?)`, [
          migration.version,
          migration.name,
          Date.now(),
        ]);
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new StorageError(
        `Migration ${migration.version} (${migration.name}) failed and was rolled back: ${reason}`,
        "MIGRATION_FAILED",
      );
    }
    applied.push(migration.version);
  }
  return { fromVersion: current, toVersion: applied.length > 0 ? (applied[applied.length - 1] ?? current) : current, applied };
}

export async function currentSchemaVersion(client: SqlClient): Promise<number> {
  const rows = await client.query<{ v: number | null }>(`SELECT MAX(version) AS v FROM ${MIGRATIONS_TABLE}`);
  return Number(rows[0]?.v ?? 0);
}
