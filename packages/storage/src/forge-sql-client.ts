import type { RunResult, SqlClient, SqlDialect, SqlParam } from "./sql-client.js";

/** The one call the Forge SQL client needs from the platform. Supplied by the Forge app. */
export type ForgeSqlExecutor = (
  sql: string,
  params: readonly SqlParam[],
) => Promise<{ rows?: readonly Record<string, unknown>[]; affectedRows?: number }>;

/**
 * Forge SQL client (MySQL dialect). The app wires `execute` to @forge/sql.
 *
 * STATUS: adapter logic is unit-tested against a fake executor only. It has NOT been verified against
 * the Forge SQL runtime. Transactions are reported as non-atomic (atomicTransactions = false) because
 * atomic multi-statement transactions in Forge SQL have not been verified here.
 */
export function createForgeSqlClient(execute: ForgeSqlExecutor): SqlClient {
  const client: SqlClient = {
    dialect: "mysql" satisfies SqlDialect,
    atomicTransactions: false,
    async query<T>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
      const result = await execute(sql, params);
      return (result.rows ?? []) as unknown as T[];
    },
    async run(sql: string, params: readonly SqlParam[] = []): Promise<RunResult> {
      const result = await execute(sql, params);
      return { changes: result.affectedRows ?? 0 };
    },
    // Best effort: statements run in sequence without rollback. Callers must not rely on atomicity.
    transaction: <T>(fn: (tx: SqlClient) => Promise<T>) => fn(client),
    async close(): Promise<void> {
      return undefined;
    },
  };
  return client;
}
