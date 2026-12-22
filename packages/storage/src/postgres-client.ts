import pg from "pg";
import type { RunResult, SqlClient, SqlDialect, SqlParam } from "./sql-client.js";

/** Rewrites the repository's "?" placeholders to PostgreSQL's numbered $n form. Quoted text is left untouched. */
export function toPgPlaceholders(sql: string): string {
  let n = 0;
  let out = "";
  let quoted = false;
  for (const ch of sql) {
    if (ch === "'") quoted = !quoted;
    if (ch === "?" && !quoted) {
      n++;
      out += `$${n}`;
    } else {
      out += ch;
    }
  }
  return out;
}

type Queryable = Pick<pg.PoolClient, "query">;

function handle(q: Queryable, dialect: SqlDialect, atomic: boolean): SqlClient {
  return {
    dialect,
    atomicTransactions: atomic,
    async query<T>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
      const res = await q.query(toPgPlaceholders(sql), [...params]);
      return res.rows as T[];
    },
    async run(sql: string, params: readonly SqlParam[] = []): Promise<RunResult> {
      const res = await q.query(toPgPlaceholders(sql), [...params]);
      return { changes: res.rowCount ?? 0 };
    },
    transaction: <T>(): Promise<T> => {
      throw new Error("nested transaction handle; use the outer transaction");
    },
    close: async () => undefined,
  };
}

/**
 * PostgreSQL client over a connection pool. Each transaction takes one dedicated connection, so BEGIN,
 * the statements and COMMIT or ROLLBACK all run on the same session.
 */
export class PostgresClient implements SqlClient {
  readonly dialect: SqlDialect = "postgres";
  readonly atomicTransactions = true;
  private readonly root: SqlClient;

  constructor(private readonly pool: pg.Pool) {
    this.root = handle(pool, "postgres", true);
  }

  static fromUrl(connectionString: string, schema?: string): PostgresClient {
    const pool = new pg.Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ...(schema ? { options: `-c search_path=${schema}` } : {}),
    });
    pool.on("error", () => undefined); // idle-client errors are surfaced by the next query, not swallowed silently there
    return new PostgresClient(pool);
  }

  query<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]> {
    return this.root.query<T>(sql, params);
  }

  run(sql: string, params?: readonly SqlParam[]): Promise<RunResult> {
    return this.root.run(sql, params);
  }

  async transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> {
    const conn = await this.pool.connect();
    try {
      await conn.query("BEGIN");
      const tx = handle(conn, "postgres", true);
      const result = await fn(tx);
      await conn.query("COMMIT");
      return result;
    } catch (err) {
      await conn.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      conn.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
