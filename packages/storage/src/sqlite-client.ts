import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

// Loaded through require so that bundlers and test transforms do not need to know about node:sqlite.
const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as { DatabaseSync: new (path: string) => DatabaseSyncType };
type DatabaseSync = DatabaseSyncType;
import type { RunResult, SqlClient, SqlDialect, SqlParam } from "./sql-client.js";

/**
 * SQLite client for local development and self-hosted use. Requires Node.js 22.13 or later,
 * which provides node:sqlite without a native build step.
 * All operations are serialized through one queue, so a transaction never interleaves with other calls.
 */
export class SqliteClient implements SqlClient {
  readonly dialect: SqlDialect = "sqlite";
  readonly atomicTransactions = true;
  private readonly db: DatabaseSync;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL;");
  }

  private enqueue<T>(job: () => T | Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
    return this.enqueue(() => rawQuery<T>(this.db, sql, params));
  }

  run(sql: string, params: readonly SqlParam[] = []): Promise<RunResult> {
    return this.enqueue(() => rawRun(this.db, sql, params));
  }

  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      const tx: SqlClient = {
        dialect: this.dialect,
        atomicTransactions: true,
        query: <R>(sql: string, params: readonly SqlParam[] = []) => Promise.resolve(rawQuery<R>(this.db, sql, params)),
        run: (sql: string, params: readonly SqlParam[] = []) => Promise.resolve(rawRun(this.db, sql, params)),
        transaction: <R>(inner: (t: SqlClient) => Promise<R>) => inner(tx),
        close: () => Promise.resolve(),
      };
      try {
        const result = await fn(tx);
        this.db.exec("COMMIT");
        return result;
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    });
  }

  /** Idempotent: closing an already closed client does nothing. */
  close(): Promise<void> {
    return this.enqueue(() => {
      if (this.closed) return;
      this.closed = true;
      this.db.close();
    });
  }
}

function rawQuery<T>(db: DatabaseSync, sql: string, params: readonly SqlParam[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

function rawRun(db: DatabaseSync, sql: string, params: readonly SqlParam[]): RunResult {
  const result = db.prepare(sql).run(...params);
  return { changes: Number(result.changes) };
}
