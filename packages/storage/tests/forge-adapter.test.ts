import { describe, it, expect } from "vitest";
import { createForgeSqlClient, runMigrations, SqlRepository, type SqlParam } from "../src/index.js";

// Adapter-level tests with a fake executor. These do NOT verify the Forge SQL runtime.
describe("Forge SQL adapter (unit, fake executor; not verified against Forge)", () => {
  it("reports the MySQL dialect and non-atomic transactions honestly", () => {
    const client = createForgeSqlClient(async () => ({ rows: [] }));
    expect(client.dialect).toBe("mysql");
    expect(client.atomicTransactions).toBe(false);
  });

  it("migrations use MySQL-compatible DDL, with no SQLite-only syntax", async () => {
    const statements: string[] = [];
    const client = createForgeSqlClient(async (sql) => {
      statements.push(sql);
      if (sql.includes("MAX(version)")) return { rows: [{ v: 0 }] };
      return { affectedRows: 0 };
    });
    await runMigrations(client);
    const ddl = statements.filter((s) => s.startsWith("CREATE TABLE"));
    expect(ddl.length).toBeGreaterThanOrEqual(6);
    for (const s of ddl) {
      expect(s).not.toMatch(/AUTOINCREMENT|WITHOUT ROWID|CREATE TRIGGER/);
    }
    expect(statements.join("\n")).toContain("VARCHAR(255) PRIMARY KEY");
  });

  it("passes bound parameters through unchanged", async () => {
    const seen: { sql: string; params: readonly SqlParam[] }[] = [];
    const client = createForgeSqlClient(async (sql, params) => {
      seen.push({ sql, params });
      return { rows: [], affectedRows: 1 };
    });
    await client.run("UPDATE findings SET status = ? WHERE id = ? AND workspace_id = ?", ["OPEN", "f1", "ws-a"]);
    expect(seen[0]?.params).toEqual(["OPEN", "f1", "ws-a"]);
  });

  it("the repository scopes every query by workspace", async () => {
    const seen: string[] = [];
    const client = createForgeSqlClient(async (sql, params) => {
      seen.push(sql);
      expect(params).toContain("ws-a");
      return { rows: [], affectedRows: 0 };
    });
    const repo = new SqlRepository(client);
    await repo.getFinding({ workspaceId: "ws-a" }, "f1");
    await repo.listActions({ workspaceId: "ws-a" });
    expect(seen.every((s) => s.includes("workspace_id"))).toBe(true);
  });
});
