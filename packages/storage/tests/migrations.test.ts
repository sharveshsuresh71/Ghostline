import { describe, it, expect, afterEach } from "vitest";
import {
  MIGRATIONS,
  SqliteClient,
  SqlRepository,
  StorageError,
  runMigrations,
  LATEST_SCHEMA_VERSION,
  type Migration,
} from "../src/index.js";
import { tempDbPath } from "./fixtures.js";

const open: SqliteClient[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});
const client = (path = tempDbPath()): SqliteClient => {
  const c = new SqliteClient(path);
  open.push(c);
  return c;
};

describe("versioned migrations", () => {
  it("a fresh database is migrated to the latest version", async () => {
    const c = client();
    const report = await runMigrations(c);
    expect(report).toEqual({ fromVersion: 0, toVersion: LATEST_SCHEMA_VERSION, applied: [1, 2] });
    const tables = (await c.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'")).map((t) => t.name);
    for (const t of ["workspaces", "findings", "evidence", "relationships", "actions", "audit_events", "schema_migrations"]) {
      expect(tables).toContain(t);
    }
  });

  it("re-running migrations is a no-op", async () => {
    const c = client();
    await runMigrations(c);
    const again = await runMigrations(c);
    expect(again.applied).toEqual([]);
    expect(again.fromVersion).toBe(LATEST_SCHEMA_VERSION);
  });

  it("a failing migration rolls back completely and leaves the previous version in place", async () => {
    const c = client();
    await runMigrations(c);
    const broken: Migration[] = [
      ...MIGRATIONS,
      {
        version: 3,
        name: "broken",
        up: {
          sqlite: ["CREATE TABLE should_not_exist (id TEXT)", "THIS IS NOT SQL"],
          mysql: ["CREATE TABLE should_not_exist (id VARCHAR(10))"],
          postgres: ["CREATE TABLE should_not_exist (id TEXT)", "THIS IS NOT SQL"],
        },
      },
    ];
    await expect(runMigrations(c, broken)).rejects.toMatchObject({ code: "MIGRATION_FAILED" });
    expect(await new SqlRepository(c).schemaVersion()).toBe(2);
    const tables = await c.query<{ name: string }>("SELECT name FROM sqlite_master WHERE name='should_not_exist'");
    expect(tables).toHaveLength(0);
  });

  it("applies a later migration on top of an existing database", async () => {
    const path = tempDbPath();
    const first = client(path);
    await runMigrations(first);
    await first.close();
    open.length = 0;
    const next: Migration[] = [
      ...MIGRATIONS,
      {
        version: 3,
        name: "add_note",
        up: {
          sqlite: ["ALTER TABLE workspaces ADD COLUMN note TEXT"],
          mysql: ["ALTER TABLE workspaces ADD COLUMN note TEXT"],
          postgres: ["ALTER TABLE workspaces ADD COLUMN note TEXT"],
        },
      },
    ];
    const report = await runMigrations(client(path), next);
    expect(report).toEqual({ fromVersion: 2, toVersion: 3, applied: [3] });
  });

  it("refuses a database whose schema is newer than this build", async () => {
    const c = client();
    await runMigrations(c);
    await c.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, 'future', 0)");
    await expect(runMigrations(c)).rejects.toMatchObject({ code: "SCHEMA_TOO_NEW" });
  });

  it("the append-only triggers exist in the SQLite schema", async () => {
    const c = client();
    await runMigrations(c);
    const triggers = (await c.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type='trigger'")).map((t) => t.name);
    expect(triggers).toEqual(expect.arrayContaining(["audit_no_update", "audit_no_delete"]));
  });

  it("every migration defines DDL for both dialects", () => {
    for (const m of MIGRATIONS) {
      expect(m.up.sqlite.length).toBeGreaterThan(0);
      expect(m.up.mysql.length).toBeGreaterThan(0);
    }
  });
  it("migration errors are StorageError instances", async () => {
    const c = client();
    await runMigrations(c);
    const bad: Migration[] = [...MIGRATIONS, { version: 3, name: "bad", up: { sqlite: ["NOPE"], mysql: ["NOPE"], postgres: ["NOPE"] } }];
    const err = await runMigrations(c, bad).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
  });
});
