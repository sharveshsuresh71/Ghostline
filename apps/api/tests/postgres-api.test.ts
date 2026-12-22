import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { randomBytes } from "node:crypto";
import { buildApp, type GhostlineApp } from "../src/app.js";

// Requires GHOSTLINE_TEST_PG_URL. Without it the suite is skipped, and the skip is reported.
const URL = process.env["GHOSTLINE_TEST_PG_URL"];
const as = (user: string) => ({ "x-ghostline-user": user });

describe.skipIf(!URL)("API on PostgreSQL (requires GHOSTLINE_TEST_PG_URL)", () => {
  const schema = `gl_api_${randomBytes(4).toString("hex")}`;
  let admin: pg.Client;
  const apps: GhostlineApp[] = [];

  const start = () =>
    buildApp({ dbPath: ":memory:", databaseUrl: URL, databaseSchema: schema, env: "development" }).then((g) => {
      apps.push(g);
      return g;
    });

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
  });
  afterAll(async () => {
    while (apps.length)
      await apps
        .pop()!
        .close()
        .catch(() => undefined);
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it("seeds, proposes, approves, executes and audits through PostgreSQL, and the state survives a restart", async () => {
    const gl = await start();
    expect((await gl.app.inject({ method: "POST", url: "/api/demo/seed", headers: as("demo-alice") })).statusCode).toBe(200);
    const propose = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: as("demo-alice"),
      payload: {
        findingId: "RG-001:r1",
        operation: "ADD_EVIDENCE_COMMENT",
        target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" },
      },
    });
    expect(propose.statusCode).toBe(201);
    const id = propose.json().action.id;
    expect((await gl.app.inject({ method: "POST", url: `/api/actions/${id}/approve`, headers: as("demo-bob") })).statusCode).toBe(200);
    expect(
      (await gl.app.inject({ method: "POST", url: `/api/actions/${id}/execute`, headers: as("demo-dave") })).json().approvalStatus,
    ).toBe("EXECUTED");
    const findingsBefore = (await gl.app.inject({ method: "GET", url: "/api/findings", headers: as("demo-alice") })).json().total;
    const auditBefore = (await gl.app.inject({ method: "GET", url: "/api/audit?limit=500", headers: as("demo-alice") })).json().total;
    await gl.close();
    apps.length = 0;

    const again = await start();
    expect((await again.app.inject({ method: "GET", url: "/api/findings", headers: as("demo-alice") })).json().total).toBe(findingsBefore);
    expect((await again.app.inject({ method: "GET", url: `/api/actions/${id}`, headers: as("demo-alice") })).json().approvalStatus).toBe(
      "EXECUTED",
    );
    expect((await again.app.inject({ method: "GET", url: "/api/audit?limit=500", headers: as("demo-alice") })).json().total).toBe(
      auditBefore,
    );
  });
});
