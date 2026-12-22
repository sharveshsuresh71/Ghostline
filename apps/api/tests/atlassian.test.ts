import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { buildApp, type GhostlineApp } from "../src/app.js";
import { DEFAULT_ATLASSIAN_SCOPES, pkcePair, type AtlassianConfig } from "../src/atlassian.js";
import { decryptToken } from "../src/token-crypto.js";
import { makeIssuer, signToken, startFakeAtlassian, tempDir, type FakeAtlassian, type TestIssuer } from "./support.js";

const REDIRECT = "https://app.example/api/integrations/atlassian/callback";
const KEY = Buffer.alloc(32, 5);
let clockMs = Date.now();
const clock = () => new Date(clockMs);

const bearer = (token: string, ws: string) => ({ authorization: `Bearer ${token}`, "x-ghostline-workspace": ws });

describe("Atlassian OAuth 2.0 (fake Atlassian server)", () => {
  let issuer: TestIssuer;
  let fake: FakeAtlassian;
  let cfg: AtlassianConfig;
  let gl: GhostlineApp;
  const tok = (sub: string) => signToken(issuer, { sub });

  beforeAll(async () => {
    issuer = await makeIssuer();
    fake = await startFakeAtlassian();
    cfg = {
      clientId: "client-123",
      clientSecret: "shh-client-secret",
      redirectUri: REDIRECT,
      authBase: fake.base,
      apiBase: fake.base,
      scopes: DEFAULT_ATLASSIAN_SCOPES,
      tokenKey: KEY,
      allowLoopbackHttp: true,
    };
    gl = await buildApp({
      dbPath: join(tempDir(), "atl.sqlite"),
      dataDir: tempDir(),
      env: "production",
      oidc: issuer.oidc,
      atlassian: cfg,
      now: clock,
    });
    await gl.seed();
    const now = clock();
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-bob", role: "approver", now });
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-carol", role: "viewer", now });
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-alice", role: "proposer", now });
    await gl.repo.ensureWorkspace({ id: "ws-other", name: "Other", platform: "jira", installationId: "inst-other", createdAt: now });
    await gl.store.upsertMembership({ workspaceId: "ws-other", userId: "user-erin", role: "approver", now });
  });
  afterAll(async () => {
    await gl.close();
    await fake.close();
  });

  /** Starts a sign-in as the given user and returns the state, and tells the fake which PKCE challenge to expect. */
  async function authorize(user: string, ws = "ws-demo") {
    const res = await gl.app.inject({ method: "POST", url: "/api/integrations/atlassian/authorize", headers: bearer(await tok(user), ws) });
    expect(res.statusCode).toBe(200);
    const url = new URL(res.json().authorizationUrl);
    fake.expectedChallenge = url.searchParams.get("code_challenge");
    return { url, state: url.searchParams.get("state")! };
  }
  const callback = (query: string) => gl.app.inject({ method: "GET", url: `/api/integrations/atlassian/callback?${query}` });

  it("starts sign-in with PKCE, exact redirect URI, a fresh state and the requested scopes", async () => {
    const { url, state } = await authorize("user-bob");
    expect(url.origin).toBe(fake.base);
    expect(url.pathname).toBe("/authorize");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("audience")).toBe("api.atlassian.com");
    expect(url.searchParams.get("scope")).toContain("offline_access");
    expect(state.length).toBeGreaterThanOrEqual(40);
    expect(url.searchParams.get("client_secret")).toBeNull();
  });

  it("only approvers can start sign-in", async () => {
    const res = await gl.app.inject({
      method: "POST",
      url: "/api/integrations/atlassian/authorize",
      headers: bearer(await tok("user-carol"), "ws-demo"),
    });
    expect(res.statusCode).toBe(403);
  });

  it("answers 503 when Atlassian is not configured, and never starts a half-configured flow", async () => {
    const plain = await buildApp({
      dbPath: join(tempDir(), "plain.sqlite"),
      dataDir: tempDir(),
      env: "production",
      oidc: issuer.oidc,
      now: clock,
    });
    try {
      await plain.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-bob", role: "approver", now: clock() });
      const res = await plain.app.inject({
        method: "POST",
        url: "/api/integrations/atlassian/authorize",
        headers: bearer(await tok("user-bob"), "ws-demo"),
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe("NOT_CONFIGURED");
    } finally {
      await plain.close();
    }
  });

  it("completes sign-in: exchanges the code with the PKCE verifier and stores encrypted tokens only", async () => {
    const { state } = await authorize("user-bob");
    const res = await callback(`code=good-code&state=${state}`);
    expect(res.statusCode).toBe(200);
    const body = res.body;
    expect(body).not.toContain("AT-1");
    expect(body).not.toContain("RT-1");
    expect(body).not.toContain("shh-client-secret");
    expect(
      res
        .json()
        .connected.map((c: { cloudId: string }) => c.cloudId)
        .sort(),
    ).toEqual(["cloud-1", "cloud-2"]);

    const rows = await gl.store.listConnections("ws-demo", "atlassian");
    const row = rows.find((r) => r.cloudId === "cloud-1");
    expect(row?.accessTokenEnc?.startsWith("v1.")).toBe(true);
    expect(row?.accessTokenEnc).not.toContain("AT-1");
    expect(row?.refreshTokenEnc).not.toContain("RT-1");
    const aad = "ws-demo|atlassian|cloud-1";
    expect(decryptToken(KEY, row!.accessTokenEnc!, aad)).toBe("AT-1");
    expect(decryptToken(KEY, row!.refreshTokenEnc!, aad)).toBe("RT-1");

    const audit = await gl.repo.listAudit({ workspaceId: "ws-demo" });
    expect(audit.some((e) => e.actionType === "ATLASSIAN_CONNECTED")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("AT-1");
  });

  it("refuses a reused state, an unknown state and a missing state", async () => {
    const { state } = await authorize("user-bob");
    expect((await callback(`code=good-code&state=${state}`)).statusCode).toBe(200);
    const reused = await callback(`code=good-code&state=${state}`);
    expect(reused.statusCode).toBe(400);
    expect(reused.json().error).toBe("CALLBACK_REJECTED");
    expect((await callback("code=good-code&state=never-issued")).statusCode).toBe(400);
    expect((await callback("code=good-code")).statusCode).toBe(400);
  });

  it("refuses an expired state and removes it", async () => {
    const { state } = await authorize("user-bob");
    clockMs += 11 * 60_000;
    try {
      expect((await callback(`code=good-code&state=${state}`)).statusCode).toBe(400);
      expect(await gl.store.consumeOAuthState(state, clock())).toBeNull();
    } finally {
      clockMs -= 11 * 60_000;
    }
  });

  it("consumes the state when the provider reports an error, and refuses without a code", async () => {
    const { state } = await authorize("user-bob");
    const denied = await callback(`error=access_denied&state=${state}`);
    expect(denied.statusCode).toBe(400);
    expect((await callback(`code=good-code&state=${state}`)).statusCode).toBe(400);
  });

  it("does not forward upstream error bodies, and stores nothing when the code is refused", async () => {
    const before = (await gl.store.listConnections("ws-demo", "atlassian")).length;
    const { state } = await authorize("user-bob");
    const res = await callback(`code=bad-code&state=${state}`);
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("secret-echo-xyz");
    expect(res.body).not.toContain("invalid_grant");
    expect((await gl.store.listConnections("ws-demo", "atlassian")).length).toBe(before);
  });

  it("maps an upstream server failure to 502 without its internal detail", async () => {
    const { state } = await authorize("user-bob");
    const res = await callback(`code=server-error&state=${state}`);
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain("stack-trace-here");
  });

  it("refuses the callback when the initiator is no longer an approver", async () => {
    const { state } = await authorize("user-bob");
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-bob", role: "viewer", now: clock() });
    try {
      expect((await callback(`code=good-code&state=${state}`)).statusCode).toBe(400);
    } finally {
      await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-bob", role: "approver", now: clock() });
    }
  });

  it("lets members list connections without any token material, and keeps tenants apart", async () => {
    const member = await gl.app.inject({
      method: "GET",
      url: "/api/integrations/atlassian",
      headers: bearer(await tok("user-carol"), "ws-demo"),
    });
    expect(member.statusCode).toBe(200);
    expect(member.body).not.toMatch(/accessTokenEnc|refreshTokenEnc|v1\./);
    expect(member.json().total).toBeGreaterThanOrEqual(2);
    const other = await gl.app.inject({
      method: "GET",
      url: "/api/integrations/atlassian",
      headers: bearer(await tok("user-erin"), "ws-other"),
    });
    expect(other.json().total).toBe(0);
  });

  it("refreshes with rotation: the new refresh token replaces the old one", async () => {
    const id = (await gl.store.listConnections("ws-demo", "atlassian")).find((r) => r.cloudId === "cloud-1")!.id;
    const res = await gl.app.inject({
      method: "POST",
      url: `/api/integrations/atlassian/connections/${id}/refresh`,
      headers: bearer(await tok("user-bob"), "ws-demo"),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("AT-2");
    const row = await gl.store.getConnection("ws-demo", id);
    expect(decryptToken(KEY, row!.accessTokenEnc!, "ws-demo|atlassian|cloud-1")).toBe("AT-2");
    expect(decryptToken(KEY, row!.refreshTokenEnc!, "ws-demo|atlassian|cloud-1")).toBe("RT-2");
    expect(fake.requests.some((r) => r.body?.["grant_type"] === "refresh_token")).toBe(true);
  });

  it("marks a connection for reconnection when Atlassian rejects its refresh credential", async () => {
    const id = (await gl.store.listConnections("ws-demo", "atlassian")).find((r) => r.cloudId === "cloud-2")!.id;
    await gl.store.updateConnectionTokens({
      workspaceId: "ws-demo",
      id,
      accessTokenEnc: "v1.x.y.z",
      refreshTokenEnc: (await import("../src/token-crypto.js")).encryptToken(KEY, "RT-REVOKED", "ws-demo|atlassian|cloud-2"),
      accessExpiresAt: clock(),
      now: clock(),
    });
    const res = await gl.app.inject({
      method: "POST",
      url: `/api/integrations/atlassian/connections/${id}/refresh`,
      headers: bearer(await tok("user-bob"), "ws-demo"),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("RECONNECT_REQUIRED");
    expect(res.body).not.toContain("rt-secret");
    const row = await gl.store.getConnection("ws-demo", id);
    expect(row?.revokedAt).not.toBeNull();
    expect(row?.refreshTokenEnc).toBeNull();
  });

  it("refresh is limited to approvers and to the caller's own workspace", async () => {
    const id = (await gl.store.listConnections("ws-demo", "atlassian")).find((r) => r.cloudId === "cloud-1")!.id;
    const viewer = await gl.app.inject({
      method: "POST",
      url: `/api/integrations/atlassian/connections/${id}/refresh`,
      headers: bearer(await tok("user-carol"), "ws-demo"),
    });
    expect(viewer.statusCode).toBe(403);
    const foreign = await gl.app.inject({
      method: "POST",
      url: `/api/integrations/atlassian/connections/${id}/refresh`,
      headers: bearer(await tok("user-erin"), "ws-other"),
    });
    expect(foreign.statusCode).toBe(404);
  });

  it("revokes locally: tokens are erased and the action is audited; remote revocation is not claimed", async () => {
    const id = (await gl.store.listConnections("ws-demo", "atlassian")).find((r) => r.cloudId === "cloud-1")!.id;
    const denied = await gl.app.inject({
      method: "POST",
      url: `/api/integrations/atlassian/connections/${id}/revoke`,
      headers: bearer(await tok("user-carol"), "ws-demo"),
    });
    expect(denied.statusCode).toBe(403);
    const res = await gl.app.inject({
      method: "POST",
      url: `/api/integrations/atlassian/connections/${id}/revoke`,
      headers: bearer(await tok("user-bob"), "ws-demo"),
    });
    expect(res.json()).toEqual({ revoked: true, remoteRevocation: false });
    const row = await gl.store.getConnection("ws-demo", id);
    expect(row?.accessTokenEnc).toBeNull();
    expect(row?.refreshTokenEnc).toBeNull();
    const again = await gl.app.inject({
      method: "POST",
      url: `/api/integrations/atlassian/connections/${id}/revoke`,
      headers: bearer(await tok("user-bob"), "ws-demo"),
    });
    expect(again.json().revoked).toBe(false);
    const audit = await gl.repo.listAudit({ workspaceId: "ws-demo" });
    expect(audit.some((e) => e.actionType === "ATLASSIAN_REVOKED")).toBe(true);
  });
});

describe("Atlassian configuration and PKCE", () => {
  it("creates an S256 challenge that matches its verifier", () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });

  it("refuses non-https endpoints outside loopback test configuration", async () => {
    const issuer = await makeIssuer();
    const base: AtlassianConfig = {
      clientId: "c",
      clientSecret: "s",
      redirectUri: REDIRECT,
      authBase: "https://auth.atlassian.com",
      apiBase: "https://api.atlassian.com",
      scopes: "read:jira-work",
      tokenKey: KEY,
    };
    const dir = tempDir();
    await expect(
      buildApp({
        dbPath: join(dir, "x.sqlite"),
        env: "production",
        oidc: issuer.oidc,
        atlassian: { ...base, redirectUri: "http://app.example/cb" },
      }),
    ).rejects.toThrow(/must use https/);
    await expect(
      buildApp({
        dbPath: join(dir, "y.sqlite"),
        env: "production",
        oidc: issuer.oidc,
        atlassian: { ...base, authBase: "http://auth.example" },
      }),
    ).rejects.toThrow(/must use https/);
    await expect(
      buildApp({ dbPath: join(dir, "z.sqlite"), env: "production", oidc: issuer.oidc, atlassian: { ...base, tokenKey: Buffer.alloc(16) } }),
    ).rejects.toThrow(/32 bytes/);
  });
});
