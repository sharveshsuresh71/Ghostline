import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { AuthStore, PostgresClient, SqlRepository, SqliteClient, summarize, type OAuthConnectionRecord } from "../src/index.js";
import { T0 } from "./fixtures.js";

const WS_A = { id: "ws-a", name: "Acme", platform: "jira" as const, installationId: "inst-a", createdAt: T0 };
const WS_B = { id: "ws-b", name: "Beta", platform: "jira" as const, installationId: "inst-b", createdAt: T0 };

function connection(over: Partial<OAuthConnectionRecord> = {}) {
  return {
    id: "conn-1",
    workspaceId: "ws-a",
    provider: "atlassian",
    cloudId: "cloud-1",
    siteUrl: "https://acme.atlassian.net",
    accessTokenEnc: "enc-access-1",
    refreshTokenEnc: "enc-refresh-1",
    accessExpiresAt: new Date(T0.getTime() + 3600_000),
    scopes: "read:jira-work offline_access",
    connectedBy: "user-1",
    now: T0,
    ...over,
  };
}

/** Shared behaviour, run against SQLite always and PostgreSQL when a server is configured. */
function suite(label: string, makeStore: () => Promise<{ store: AuthStore; close: () => Promise<void> }>) {
  describe(`auth store on ${label}`, () => {
    let store: AuthStore;
    let close: () => Promise<void>;

    beforeAll(async () => {
      const made = await makeStore();
      store = made.store;
      close = made.close;
    });
    afterAll(async () => close());

    it("stores a membership and returns the role for that workspace only", async () => {
      await store.upsertMembership({ workspaceId: "ws-a", userId: "u1", role: "approver", now: T0 });
      expect((await store.getMembership("ws-a", "u1"))?.role).toBe("approver");
      expect(await store.getMembership("ws-b", "u1")).toBeNull();
    });

    it("updates an existing membership instead of duplicating it", async () => {
      await store.upsertMembership({ workspaceId: "ws-a", userId: "u1", role: "viewer", now: T0 });
      expect((await store.getMembership("ws-a", "u1"))?.role).toBe("viewer");
      expect((await store.listMembershipsForUser("u1")).length).toBe(1);
    });

    it("consumes OAuth state exactly once", async () => {
      await store.createOAuthState({
        state: "s-once",
        workspaceId: "ws-a",
        userId: "u1",
        codeVerifier: "v",
        redirectUri: "https://app.example/cb",
        now: T0,
        expiresAt: new Date(T0.getTime() + 600_000),
      });
      const first = await store.consumeOAuthState("s-once", T0);
      expect(first?.workspaceId).toBe("ws-a");
      expect(await store.consumeOAuthState("s-once", T0)).toBeNull();
    });

    it("refuses expired OAuth state and removes it", async () => {
      await store.createOAuthState({
        state: "s-old",
        workspaceId: "ws-a",
        userId: "u1",
        codeVerifier: "v",
        redirectUri: "https://app.example/cb",
        now: T0,
        expiresAt: new Date(T0.getTime() + 1000),
      });
      expect(await store.consumeOAuthState("s-old", new Date(T0.getTime() + 5000))).toBeNull();
      expect(await store.consumeOAuthState("s-old", T0)).toBeNull();
    });

    it("keeps connections workspace-scoped and never returns token columns in summaries", async () => {
      await store.upsertConnection(connection());
      const [row] = await store.listConnections("ws-a", "atlassian");
      expect(row).toBeDefined();
      expect(await store.listConnections("ws-b", "atlassian")).toEqual([]);
      expect(await store.getConnection("ws-b", "conn-1")).toBeNull();
      const summary = summarize(row!);
      expect(JSON.stringify(summary)).not.toContain("enc-access-1");
      expect(JSON.stringify(summary)).not.toContain("enc-refresh-1");
    });

    it("updates tokens on refresh and erases them on revocation", async () => {
      const updated = await store.updateConnectionTokens({
        workspaceId: "ws-a",
        id: "conn-1",
        accessTokenEnc: "enc-access-2",
        refreshTokenEnc: "enc-refresh-2",
        accessExpiresAt: new Date(T0.getTime() + 7200_000),
        now: T0,
      });
      expect(updated).toBe(true);
      expect(
        await store.updateConnectionTokens({
          workspaceId: "ws-b",
          id: "conn-1",
          accessTokenEnc: "x",
          refreshTokenEnc: "y",
          accessExpiresAt: T0,
          now: T0,
        }),
      ).toBe(false);

      expect(await store.revokeConnection("ws-a", "conn-1", T0)).toBe(true);
      const after = await store.getConnection("ws-a", "conn-1");
      expect(after?.accessTokenEnc).toBeNull();
      expect(after?.refreshTokenEnc).toBeNull();
      expect(after?.revokedAt).not.toBeNull();
      expect(await store.revokeConnection("ws-a", "conn-1", T0)).toBe(false);
    });
  });
}

suite("SQLite", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "gl-auth-")), "auth.sqlite");
  const client = new SqliteClient(path);
  const repo = new SqlRepository(client);
  await repo.migrate();
  await repo.ensureWorkspace(WS_A);
  await repo.ensureWorkspace(WS_B);
  return { store: new AuthStore(client), close: () => repo.close() };
});

const URL = process.env["GHOSTLINE_TEST_PG_URL"];
describe.skipIf(!URL)("auth store on PostgreSQL (requires GHOSTLINE_TEST_PG_URL)", () => {
  const schema = `gl_auth_${randomBytes(4).toString("hex")}`;
  let admin: pg.Client;
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
  });
  afterAll(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });
  suite("PostgreSQL", async () => {
    const client = PostgresClient.fromUrl(URL!, schema);
    const repo = new SqlRepository(client);
    await repo.migrate();
    await repo.ensureWorkspace(WS_A);
    await repo.ensureWorkspace(WS_B);
    return { store: new AuthStore(client), close: () => repo.close() };
  });
});
