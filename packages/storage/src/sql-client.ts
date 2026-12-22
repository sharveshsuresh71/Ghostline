export type SqlDialect = "sqlite" | "mysql" | "postgres";
export type SqlParam = string | number | bigint | null;

export interface RunResult {
  /** Rows changed by the statement, when the driver reports it. */
  changes: number;
}

/**
 * Minimal database surface the repository needs. Implemented for SQLite and for Forge SQL.
 * Inside transaction(), `tx` is the handle to use for every statement of that transaction.
 */
export interface SqlClient {
  readonly dialect: SqlDialect;
  /** False when the driver cannot guarantee atomic transactions. Reported, never assumed. */
  readonly atomicTransactions: boolean;
  query<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
  run(sql: string, params?: readonly SqlParam[]): Promise<RunResult>;
  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
