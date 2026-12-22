import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { randomBytes } from "node:crypto";
import { buildApp, type GhostlineApp } from "../src/app.js";
import { makeIssuer, signToken, tempDir, type TestIssuer } from "./support.js";

// Needs a real PostgreSQL server. Set GHOSTLINE_TEST_PG_URL; otherwise this suite is reported as skipped.
const URL = process.env["GHOSTLINE_TEST_PG_URL"];

describe.skipIf(!URL)("production identity persists across PostgreSQL restarts (requires GHOSTLINE_TEST_PG_URL)", () => {
  const schema = `gl_idp_${randomBytes(4).toString("hex")}`;
  let admin: pg.Client;
  let issuer: TestIssuer;
  const opts = () => ({
    dbPath: "unused",
    databaseUrl: URL!,
    databaseSchema: schema,
    dataDir: tempDir(),
    env: "production" as const,
    oidc: issuer.oidc,
  });

  beforeAll(async () => {
    issuer = await makeIssuer();
    admin = new pg.Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
  });
  afterAll(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it("keeps memberships and revocations across a restart, and refuses removed members afterwards", async () => {
    let gl: GhostlineApp = await buildApp(opts());
    await gl.seed();
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-bob", role: "approver", now: new Date() });
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-carol", role: "viewer", now: new Date() });
    const bobToken = await signToken(issuer, { sub: "user-bob" });
    const carolToken = await signToken(issuer, { sub: "user-carol" });
    expect(
      (
        await gl.app.inject({
          method: "GET",
          url: "/api/findings",
          headers: { authorization: `Bearer ${bobToken}`, "x-ghostline-workspace": "ws-demo" },
        })
      ).statusCode,
    ).toBe(200);
    await gl.close();

    gl = await buildApp(opts());
    try {
      const bob = await gl.app.inject({
        method: "GET",
        url: "/api/overview",
        headers: { authorization: `Bearer ${bobToken}`, "x-ghostline-workspace": "ws-demo" },
      });
      expect(bob.statusCode).toBe(200);
      expect(bob.json().findingsTotal).toBe(12);
      expect(await gl.store.deleteMembership("ws-demo", "user-carol")).toBe(true);
      const carol = await gl.app.inject({
        method: "GET",
        url: "/api/overview",
        headers: { authorization: `Bearer ${carolToken}`, "x-ghostline-workspace": "ws-demo" },
      });
      expect(carol.statusCode).toBe(403);
    } finally {
      await gl.close();
    }
  });

  it("applied the identity schema migration and records the schema version", async () => {
    const c = new pg.Client({ connectionString: URL });
    await c.connect();
    try {
      await c.query(`SET search_path TO ${schema}`);
      const rows = await c.query("SELECT version, name FROM schema_migrations ORDER BY version");
      expect(rows.rows.map((r) => r.version)).toEqual([1, 2]);
      const tables = await c.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name IN ('memberships','oauth_states','oauth_connections') ORDER BY table_name",
        [schema],
      );
      expect(tables.rows.map((r) => r.table_name)).toEqual(["memberships", "oauth_connections", "oauth_states"]);
    } finally {
      await c.end();
    }
  });
});
