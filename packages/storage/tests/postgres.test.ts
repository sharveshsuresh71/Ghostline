import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { randomBytes } from "node:crypto";
import { PostgresClient, SqlRepository, StorageError, runMigrations, MIGRATIONS, toPgPlaceholders, type Migration } from "../src/index.js";
import { action, audit, evidence, finding, relationship, T0, T1 } from "./fixtures.js";

// These tests need a real PostgreSQL server. Set GHOSTLINE_TEST_PG_URL to run them; otherwise they are skipped
// and reported as skipped, never as passed.
const URL = process.env["GHOSTLINE_TEST_PG_URL"];
const WS_A = { id: "ws-a", name: "Acme", platform: "jira" as const, installationId: "inst-a", createdAt: T0 };
const WS_B = { id: "ws-b", name: "Beta", platform: "jira" as const, installationId: "inst-b", createdAt: T0 };
const A = { workspaceId: "ws-a" };
const B = { workspaceId: "ws-b" };

describe("placeholder conversion (no database needed)", () => {
  it("rewrites ? to numbered placeholders in order", () => {
    expect(toPgPlaceholders("SELECT * FROM t WHERE a = ? AND b = ?")).toBe("SELECT * FROM t WHERE a = $1 AND b = $2");
  });
  it("leaves question marks inside quoted text alone", () => {
    expect(toPgPlaceholders("SELECT '?' AS q WHERE id = ?")).toBe("SELECT '?' AS q WHERE id = $1");
  });
  it("PostgreSQL DDL is defined for the current migration", () => {
    expect(MIGRATIONS[0]?.up.postgres.length).toBeGreaterThan(5);
  });
});

describe.skipIf(!URL)("PostgreSQL storage (requires GHOSTLINE_TEST_PG_URL)", () => {
  const schema = `gl_test_${randomBytes(4).toString("hex")}`;
  const clients: PostgresClient[] = [];
  let admin: pg.Client;

  const open = (): PostgresClient => {
    const c = PostgresClient.fromUrl(URL!, schema);
    clients.push(c);
    return c;
  };

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
  });
  afterAll(async () => {
    for (const c of clients) await c.close().catch(() => undefined);
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  async function repo(): Promise<SqlRepository> {
    const r = new SqlRepository(open());
    await r.migrate();
    await r.ensureWorkspace(WS_A);
    await r.ensureWorkspace(WS_B);
    return r;
  }

  it("migrates a fresh schema to the latest version, and a second run is a no-op", async () => {
    const c = open();
    const first = await runMigrations(c);
    expect(first.applied).toEqual([1, 2]);
    const second = await runMigrations(c);
    expect(second.applied).toEqual([]);
    const tables = (
      await c.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()")
    ).map((t) => t.table_name);
    for (const t of ["workspaces", "findings", "evidence", "relationships", "actions", "audit_events", "schema_migrations"])
      expect(tables).toContain(t);
  });

  it("a failing migration rolls back completely (transactional DDL)", async () => {
    const c = open();
    await runMigrations(c);
    const bad: Migration[] = [
      ...MIGRATIONS,
      {
        version: 3,
        name: "broken",
        up: { postgres: ["CREATE TABLE should_not_exist (id TEXT)", "THIS IS NOT SQL"], sqlite: [], mysql: [] },
      },
    ];
    await expect(runMigrations(c, bad)).rejects.toMatchObject({ code: "MIGRATION_FAILED" });
    const leftover = await c.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'should_not_exist'",
    );
    expect(leftover).toHaveLength(0);
    expect(await new SqlRepository(c).schemaVersion()).toBe(2);
  });

  it("findings, evidence and relationships are isolated by workspace", async () => {
    const r = await repo();
    const f = finding();
    await r.upsertFinding(A, f, [evidence(f.id)]);
    await r.upsertRelationship(A, relationship("a"));
    await r.createAction(A, action(f.id));
    await r.appendAudit(A, audit("ws-a"));

    expect(await r.getFinding(B, f.id)).toBeNull();
    expect(await r.listFindings(B)).toEqual([]);
    expect(await r.listRelationships(B)).toEqual([]);
    expect(await r.listActions(B)).toEqual([]);
    expect(await r.listAudit(B)).toEqual([]);
    expect(await r.updateFindingStatus(B, f.id, "INVESTIGATING", T1)).toBe(false);
    expect(await r.deleteFinding(B, f.id)).toBe(false);
  });

  it("refuses cross-workspace writes and cross-workspace id takeover", async () => {
    const r = await repo();
    await expect(r.upsertFinding(B, finding({ workspaceId: "ws-a" }), [])).rejects.toMatchObject({ code: "CROSS_WORKSPACE_WRITE" });
    const f = finding({ id: "RG-001:takeover" });
    await r.upsertFinding(A, f, []);
    await expect(r.upsertFinding(B, finding({ id: "RG-001:takeover", workspaceId: "ws-b" }), [])).rejects.toMatchObject({
      code: "CROSS_WORKSPACE_WRITE",
    });
  });

  it("preserves exact evidence offsets, excerpt bytes, URL, truncation flag and timestamps", async () => {
    const r = await repo();
    const f = finding({ id: "RG-001:exact" });
    const ev = evidence(f.id, { id: `${f.id}#s1@12-48`, truncated: true, excerpt: "A\r\nB  héllo ✓\t" });
    await r.upsertFinding(A, f, [ev]);
    const got = (await r.getFinding(A, f.id))!.evidence[0]!;
    expect(got).toEqual(ev);
    expect(got.excerpt).toBe("A\r\nB  héllo ✓\t");
    expect(got.sourceUpdatedAt?.toISOString()).toBe(T0.toISOString());
  });

  it("a failing evidence write inside the transaction leaves no finding behind", async () => {
    const r = await repo();
    const f = finding({ id: "RG-001:partial" });
    const good = evidence(f.id, { id: `${f.id}#g` });
    const broken = { ...good, id: `${f.id}#bad`, location: { field: "comment" as const, start: 9, end: 2 } };
    await expect(r.upsertFinding(A, f, [good, broken as typeof good])).rejects.toBeInstanceOf(StorageError);
    expect(await r.getFinding(A, f.id)).toBeNull();
  });

  it("the audit log is append-only at the database level", async () => {
    const r = await repo();
    await r.appendAudit(A, audit("ws-a", { id: "append-1" }));
    const raw = open();
    await expect(raw.run("UPDATE audit_events SET outcome = 'FAILURE'")).rejects.toThrow(/append-only/);
    await expect(raw.run("DELETE FROM audit_events")).rejects.toThrow(/append-only/);
    expect((await r.listAudit(A)).find((e) => e.id === "append-1")?.outcome).toBe("SUCCESS");
  });

  it("data survives a restart: a new client reads what an earlier client wrote", async () => {
    const r1 = await repo();
    const f = finding({ id: "RG-001:restart" });
    await r1.upsertFinding(A, f, [evidence(f.id)]);
    await r1.close();
    const r2 = new SqlRepository(open());
    expect((await r2.getFinding(A, f.id))?.finding).toEqual(f);
  });

  it("exactly one of two concurrent claims on an approved action succeeds", async () => {
    const r = await repo();
    const f = finding({ id: "RG-001:claim" });
    await r.upsertFinding(A, f, []);
    await r.createAction(A, action(f.id, { id: "claim-act", idempotencyKey: "claim-key", approvalStatus: "APPROVED" }));
    const results = await Promise.all([
      r.transitionAction(A, "claim-act", "APPROVED", "EXECUTING"),
      r.transitionAction(A, "claim-act", "APPROVED", "EXECUTING"),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("creating an action with an existing idempotency key returns the existing action", async () => {
    const r = await repo();
    const f = finding({ id: "RG-001:idem" });
    await r.upsertFinding(A, f, []);
    const first = await r.createAction(A, action(f.id, { id: "idem-1", idempotencyKey: "idem-key" }));
    const second = await r.createAction(A, action(f.id, { id: "idem-2", idempotencyKey: "idem-key" }));
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.action.id).toBe("idem-1");
  });
});
