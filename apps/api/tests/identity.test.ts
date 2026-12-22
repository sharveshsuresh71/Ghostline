import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "node:path";
import { SignJWT } from "jose";
import { buildApp, type GhostlineApp } from "../src/app.js";
import { loadAppOptions, ConfigError } from "../src/config.js";
import { decryptToken, encryptToken, parseTokenKey } from "../src/token-crypto.js";
import { hmacToken, makeIssuer, signToken, tempDir, unsignedToken, type TestIssuer } from "./support.js";

const bearer = (token: string, ws?: string) => ({
  authorization: `Bearer ${token}`,
  ...(ws ? { "x-ghostline-workspace": ws } : {}),
});

const clockMs = Date.now();
const clock = () => new Date(clockMs);

async function production(issuer: TestIssuer, extra: Partial<Parameters<typeof buildApp>[0]> = {}): Promise<GhostlineApp> {
  return buildApp({ dbPath: join(tempDir(), "gl.sqlite"), dataDir: tempDir(), env: "production", oidc: issuer.oidc, now: clock, ...extra });
}

describe("OIDC bearer verification", () => {
  let issuer: TestIssuer;
  let gl: GhostlineApp;

  beforeAll(async () => {
    issuer = await makeIssuer();
    gl = await production(issuer);
    await gl.seed();
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-alice", role: "viewer", now: clock() });
  });
  afterAll(async () => gl.close());

  it("accepts a valid token for a member", async () => {
    const res = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(await signToken(issuer), "ws-demo") });
    expect(res.statusCode).toBe(200);
    expect(res.json().dataset).toBe("SYNTHETIC");
  });

  it("refuses a request with no credentials", async () => {
    const res = await gl.app.inject({ method: "GET", url: "/api/overview", headers: { "x-ghostline-workspace": "ws-demo" } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe("UNAUTHENTICATED");
  });

  it("refuses the development header in production", async () => {
    const res = await gl.app.inject({ method: "GET", url: "/api/overview", headers: { "x-ghostline-user": "demo-bob" } });
    expect(res.statusCode).toBe(401);
  });

  const refused: Array<[string, () => Promise<string>]> = [
    ["garbage", async () => "not-a-jwt"],
    ["expired", async () => signToken(issuer, { iat: Math.floor(Date.now() / 1000) - 700, exp: Math.floor(Date.now() / 1000) - 100 })],
    ["wrong audience", async () => signToken(issuer, { aud: "someone-else" })],
    ["wrong issuer", async () => signToken(issuer, { iss: "https://evil.example" })],
    ["signed by another key", async () => signWithOther()],
    ["alg none", async () => unsignedToken()],
    ["HS256 with public material", async () => hmacToken()],
    [
      "lifetime over the maximum",
      async () => signToken(issuer, { iat: Math.floor(Date.now() / 1000) - 10, exp: Math.floor(Date.now() / 1000) + 7200 }),
    ],
    ["no subject claim", async () => noSubject()],
  ];

  async function signWithOther(): Promise<string> {
    const other = await makeIssuer();
    return signToken({ ...issuer, privateKey: other.privateKey });
  }

  async function noSubject(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: issuer.kid })
      .setIssuer("https://issuer.test.example")
      .setAudience("ghostline-api")
      .setIssuedAt(now)
      .setExpirationTime(now + 600)
      .sign(issuer.privateKey);
  }

  for (const [name, make] of refused) {
    it(`refuses a ${name} token with 401`, async () => {
      const token = await make();
      const res = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(token, "ws-demo") });
      expect(res.statusCode, name).toBe(401);
      expect(res.json().error).toBe("UNAUTHENTICATED");
      // The reason is deliberately not disclosed.
      expect(res.body).not.toMatch(/signature|audience|issuer|expired|jwt|algorithm/i);
    });
  }
});

describe("workspace membership and roles", () => {
  let issuer: TestIssuer;
  let gl: GhostlineApp;
  const tok = (sub: string) => signToken(issuer, { sub });

  beforeAll(async () => {
    issuer = await makeIssuer();
    gl = await production(issuer);
    await gl.seed();
    const now = clock();
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-alice", role: "proposer", now });
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-bob", role: "approver", now });
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-carol", role: "viewer", now });
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-dave", role: "executor", now });
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-root", role: "admin", now });
  });
  afterAll(async () => gl.close());

  it("refuses a valid token for a workspace the user does not belong to, with the same message as an unknown workspace", async () => {
    const a = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(await tok("user-carol"), "ws-nonexistent") });
    const b = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(await tok("user-nobody"), "ws-demo") });
    expect(a.statusCode).toBe(403);
    expect(b.statusCode).toBe(403);
    expect(a.json()).toEqual(b.json());
  });

  it("refuses a malformed workspace header", async () => {
    const res = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(await tok("user-carol"), "ws demo;drop") });
    expect(res.statusCode).toBe(403);
  });

  it("requires a workspace for workspace routes, and lets the session route list memberships", async () => {
    const overview = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(await tok("user-carol")) });
    expect(overview.statusCode).toBe(400);
    expect(overview.json().error).toBe("WORKSPACE_REQUIRED");
    const session = await gl.app.inject({ method: "GET", url: "/api/session", headers: bearer(await tok("user-carol")) });
    expect(session.statusCode).toBe(200);
    expect(session.json().memberships).toEqual([{ workspaceId: "ws-demo", role: "viewer" }]);
    expect(session.json().workspace).toBeNull();
  });

  it("enforces roles: a viewer can read but cannot propose or approve", async () => {
    const read = await gl.app.inject({ method: "GET", url: "/api/findings", headers: bearer(await tok("user-carol"), "ws-demo") });
    expect(read.statusCode).toBe(200);
    const propose = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: bearer(await tok("user-carol"), "ws-demo"),
      payload: {
        findingId: "RG-001:r1",
        operation: "ADD_EVIDENCE_COMMENT",
        target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" },
      },
    });
    expect(propose.statusCode).toBe(403);
  });

  it("runs the approval workflow with separated roles", async () => {
    const payload = {
      findingId: "RG-001:r1",
      operation: "ADD_EVIDENCE_COMMENT",
      target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" },
    };
    const proposed = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: bearer(await tok("user-alice"), "ws-demo"),
      payload,
    });
    expect(proposed.statusCode).toBe(201);
    const id = proposed.json().action.id;
    const selfApprove = await gl.app.inject({
      method: "POST",
      url: `/api/actions/${id}/approve`,
      headers: bearer(await tok("user-alice"), "ws-demo"),
    });
    expect(selfApprove.statusCode).toBe(403);
    const approved = await gl.app.inject({
      method: "POST",
      url: `/api/actions/${id}/approve`,
      headers: bearer(await tok("user-bob"), "ws-demo"),
    });
    expect(approved.statusCode).toBe(200);
    const viewerExec = await gl.app.inject({
      method: "POST",
      url: `/api/actions/${id}/execute`,
      headers: bearer(await tok("user-carol"), "ws-demo"),
    });
    expect(viewerExec.statusCode).toBe(403);
    const executed = await gl.app.inject({
      method: "POST",
      url: `/api/actions/${id}/execute`,
      headers: bearer(await tok("user-dave"), "ws-demo"),
    });
    expect(executed.statusCode).toBe(200);
    expect(executed.json().approvalStatus).toBe("EXECUTED");
  });

  it("removing a membership takes effect on the very next request", async () => {
    const t = await tok("user-carol");
    expect((await gl.app.inject({ method: "GET", url: "/api/findings", headers: bearer(t, "ws-demo") })).statusCode).toBe(200);
    expect(await gl.store.deleteMembership("ws-demo", "user-carol")).toBe(true);
    expect((await gl.app.inject({ method: "GET", url: "/api/findings", headers: bearer(t, "ws-demo") })).statusCode).toBe(403);
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-carol", role: "viewer", now: clock() });
  });

  it("lets only an administrator of the same workspace manage members", async () => {
    const body = { userId: "user-new", role: "approver" };
    const denied = await gl.app.inject({
      method: "POST",
      url: "/api/workspaces/ws-demo/members",
      headers: bearer(await tok("user-bob"), "ws-demo"),
      payload: body,
    });
    expect(denied.statusCode).toBe(403);
    const granted = await gl.app.inject({
      method: "POST",
      url: "/api/workspaces/ws-demo/members",
      headers: bearer(await tok("user-root"), "ws-demo"),
      payload: body,
    });
    expect(granted.statusCode).toBe(200);
    expect((await gl.store.getMembership("ws-demo", "user-new"))?.role).toBe("approver");
    const otherWorkspace = await gl.app.inject({
      method: "POST",
      url: "/api/workspaces/ws-other/members",
      headers: bearer(await tok("user-root"), "ws-demo"),
      payload: body,
    });
    expect(otherWorkspace.statusCode).toBe(403);
    const badRole = await gl.app.inject({
      method: "POST",
      url: "/api/workspaces/ws-demo/members",
      headers: bearer(await tok("user-root"), "ws-demo"),
      payload: { userId: "x", role: "superuser" },
    });
    expect(badRole.statusCode).toBe(400);
  });
});

describe("workspace isolation", () => {
  let issuer: TestIssuer;
  let gl: GhostlineApp;
  const tok = (sub: string) => signToken(issuer, { sub });
  let demoActionId = "";

  beforeAll(async () => {
    issuer = await makeIssuer();
    gl = await production(issuer);
    await gl.seed();
    const now = clock();
    await gl.repo.ensureWorkspace({ id: "ws-other", name: "Other tenant", platform: "jira", installationId: "inst-other", createdAt: now });
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-alice", role: "proposer", now });
    await gl.store.upsertMembership({ workspaceId: "ws-other", userId: "user-erin", role: "approver", now });
    await gl.store.upsertMembership({ workspaceId: "ws-other", userId: "user-erin-proposer", role: "proposer", now });
    await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-bob", role: "approver", now });
    const proposed = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: bearer(await tok("user-alice"), "ws-demo"),
      payload: {
        findingId: "RG-001:r1",
        operation: "ADD_EVIDENCE_COMMENT",
        target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" },
      },
    });
    demoActionId = proposed.json().action.id;
  });
  afterAll(async () => gl.close());

  it("shows another tenant an empty, unconnected workspace rather than the demo data", async () => {
    const res = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(await tok("user-erin"), "ws-other") });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ dataset: "NONE", findingsTotal: 0, issues: 0, dependencyLinks: 0, auditEvents: 0 });
    const demo = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(await tok("user-bob"), "ws-demo") });
    expect(demo.json().findingsTotal).toBeGreaterThan(0);
  });

  it("does not reveal another tenant's findings, actions, graph or settings", async () => {
    const t = await tok("user-erin");
    expect((await gl.app.inject({ method: "GET", url: "/api/findings", headers: bearer(t, "ws-other") })).json().total).toBe(0);
    expect((await gl.app.inject({ method: "GET", url: "/api/findings/RG-001:r1", headers: bearer(t, "ws-other") })).statusCode).toBe(404);
    expect((await gl.app.inject({ method: "GET", url: `/api/actions/${demoActionId}`, headers: bearer(t, "ws-other") })).statusCode).toBe(
      404,
    );
    expect((await gl.app.inject({ method: "GET", url: "/api/graph", headers: bearer(t, "ws-other") })).json().nodes).toEqual([]);
    expect((await gl.app.inject({ method: "GET", url: "/api/settings", headers: bearer(t, "ws-other") })).statusCode).toBe(409);
    expect((await gl.app.inject({ method: "GET", url: "/api/audit", headers: bearer(t, "ws-other") })).json().total).toBe(0);
  });

  it("refuses cross-tenant writes against demo records, without revealing that they exist", async () => {
    const t = await tok("user-erin");
    const approve = await gl.app.inject({ method: "POST", url: `/api/actions/${demoActionId}/approve`, headers: bearer(t, "ws-other") });
    expect(approve.statusCode).toBe(404);
    const execute = await gl.app.inject({ method: "POST", url: `/api/actions/${demoActionId}/execute`, headers: bearer(t, "ws-other") });
    expect(execute.statusCode).toBe(409);
    const propose = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: bearer(await tok("user-erin-proposer"), "ws-other"),
      payload: {
        findingId: "RG-001:r1",
        operation: "ADD_EVIDENCE_COMMENT",
        target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" },
      },
    });
    expect(propose.statusCode).toBe(404);
    const demoStill = await gl.app.inject({
      method: "GET",
      url: `/api/actions/${demoActionId}`,
      headers: bearer(await tok("user-bob"), "ws-demo"),
    });
    expect(demoStill.json().approvalStatus).toBe("PENDING");
  });

  it("a user with no membership in the demo workspace cannot read it, even knowing the ids", async () => {
    const res = await gl.app.inject({
      method: "GET",
      url: `/api/actions/${demoActionId}`,
      headers: bearer(await tok("user-erin"), "ws-demo"),
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("every API route requires authentication in production", () => {
  let issuer: TestIssuer;
  let gl: GhostlineApp;
  beforeAll(async () => {
    issuer = await makeIssuer();
    gl = await production(issuer);
  });
  afterAll(async () => gl.close());

  const routes: Array<[string, string]> = [
    ["GET", "/api/session"],
    ["GET", "/api/workspaces"],
    ["POST", "/api/workspaces/ws-demo/members"],
    ["GET", "/api/overview"],
    ["GET", "/api/findings"],
    ["GET", "/api/findings/RG-001:r1"],
    ["POST", "/api/findings/RG-001:r1/status"],
    ["GET", "/api/graph"],
    ["POST", "/api/actions"],
    ["GET", "/api/actions"],
    ["GET", "/api/actions/x"],
    ["POST", "/api/actions/x/approve"],
    ["POST", "/api/actions/x/reject"],
    ["POST", "/api/actions/x/execute"],
    ["GET", "/api/audit"],
    ["GET", "/api/settings"],
    ["PUT", "/api/settings/detection"],
    ["POST", "/api/demo/seed"],
    ["POST", "/api/demo/mutate"],
    ["POST", "/api/demo/reset"],
    ["POST", "/api/integrations/atlassian/authorize"],
    ["GET", "/api/integrations/atlassian"],
    ["POST", "/api/integrations/atlassian/connections/x/refresh"],
    ["POST", "/api/integrations/atlassian/connections/x/revoke"],
  ];
  for (const [method, url] of routes) {
    it(`${method} ${url} answers 401 without credentials`, async () => {
      const res = await gl.app.inject({ method: method as "GET", url, payload: {} });
      expect(res.statusCode).toBe(401);
    });
  }

  it("keeps health public and leaves the OAuth callback to its own state check", async () => {
    expect((await gl.app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    // Without Atlassian configuration the callback reports NOT_CONFIGURED. It is not an authentication failure.
    const cb = await gl.app.inject({ method: "GET", url: "/api/integrations/atlassian/callback?code=x&state=y" });
    expect(cb.statusCode).toBe(503);
  });
});

describe("public synthetic demo", () => {
  let gl: GhostlineApp;
  beforeAll(async () => {
    gl = await buildApp({ dbPath: join(tempDir(), "gl.sqlite"), dataDir: tempDir(), env: "production", publicDemo: true, now: clock });
    await gl.seed();
  });
  afterAll(async () => gl.close());

  it("lets an anonymous visitor read the synthetic demo", async () => {
    const overview = await gl.app.inject({ method: "GET", url: "/api/overview" });
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toMatchObject({ dataset: "SYNTHETIC" });
    expect((await gl.app.inject({ method: "GET", url: "/api/findings" })).json().total).toBeGreaterThan(0);
    expect((await gl.app.inject({ method: "GET", url: "/api/graph" })).statusCode).toBe(200);
    expect((await gl.app.inject({ method: "GET", url: "/api/session" })).json()).toMatchObject({
      authentication: "anonymous",
      publicDemo: true,
      roles: [],
    });
  });

  it("refuses every write for anonymous visitors", async () => {
    const writes: Array<[string, string, object]> = [
      [
        "POST",
        "/api/actions",
        { findingId: "RG-001:r1", operation: "ADD_EVIDENCE_COMMENT", target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" } },
      ],
      ["POST", "/api/actions/x/approve", {}],
      ["POST", "/api/actions/x/execute", {}],
      ["POST", "/api/findings/RG-001:r1/status", { status: "INVESTIGATING" }],
      ["PUT", "/api/settings/detection", { minContributionEvents: 2 }],
      ["POST", "/api/workspaces/ws-demo/members", { userId: "x", role: "admin" }],
    ];
    for (const [method, url, payload] of writes) {
      const res = await gl.app.inject({ method: method as "POST", url, payload });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it("does not register the Atlassian routes at all", async () => {
    // Authenticated paths answer 401 to an anonymous caller, so the registration check uses the unauthenticated callback.
    const callback = await gl.app.inject({ method: "GET", url: "/api/integrations/atlassian/callback?code=x&state=y" });
    expect(callback.statusCode).toBe(404);
    const list = await gl.app.inject({ method: "GET", url: "/api/integrations/atlassian" });
    expect(list.statusCode).toBe(401);
  });

  it("refuses to start with Atlassian credentials, and production without sign-in", async () => {
    const dir = tempDir();
    await expect(
      buildApp({
        dbPath: join(dir, "a.sqlite"),
        env: "production",
        publicDemo: true,
        atlassian: {
          clientId: "c",
          clientSecret: "s",
          redirectUri: "https://app.example/cb",
          authBase: "https://auth.atlassian.com",
          apiBase: "https://api.atlassian.com",
          scopes: "read:jira-work",
          tokenKey: Buffer.alloc(32, 1),
        },
      }),
    ).rejects.toThrow(/Public demo mode must not/);
    await expect(buildApp({ dbPath: join(dir, "b.sqlite"), env: "production" })).rejects.toThrow(/requires sign-in configuration/);
  });
});

describe("headers, CORS and rate limiting", () => {
  let gl: GhostlineApp;
  let corsGl: GhostlineApp;
  let limitedGl: GhostlineApp;
  let issuer: TestIssuer;

  beforeAll(async () => {
    issuer = await makeIssuer();
    gl = await production(issuer);
    corsGl = await production(issuer, { corsOrigins: ["https://app.example"] });
    limitedGl = await buildApp({
      dbPath: join(tempDir(), "l.sqlite"),
      dataDir: tempDir(),
      env: "development",
      rateLimitMax: 3,
      now: clock,
    });
  });
  afterAll(async () => {
    await gl.close();
    await corsGl.close();
    await limitedGl.close();
  });

  it("sends no-store and security headers on API responses", async () => {
    const res = await gl.app.inject({ method: "GET", url: "/api/health" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBeDefined();
    const api = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(await signToken(issuer), "ws-demo") });
    expect(api.headers["cache-control"]).toBe("no-store");
  });

  it("allows only the configured origin, and only with exact matching", async () => {
    const ok = await corsGl.app.inject({
      method: "OPTIONS",
      url: "/api/overview",
      headers: { origin: "https://app.example", "access-control-request-method": "GET" },
    });
    expect(ok.headers["access-control-allow-origin"]).toBe("https://app.example");
    expect(ok.headers["access-control-allow-credentials"]).toBeUndefined();
    const other = await corsGl.app.inject({
      method: "OPTIONS",
      url: "/api/overview",
      headers: { origin: "https://app.example.evil.test", "access-control-request-method": "GET" },
    });
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("rate limits a client and answers 429 when the limit is exceeded", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push(
        (await limitedGl.app.inject({ method: "GET", url: "/api/session", headers: { "x-ghostline-user": "demo-carol" } })).statusCode,
      );
    }
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses[3]).toBe(429);
  });
});

describe("configuration loading (fails closed)", () => {
  const dir = tempDir();
  const ISSUER_URL = "https://issuer.example";
  const base = {
    GHOSTLINE_OIDC_ISSUER: ISSUER_URL,
    GHOSTLINE_OIDC_AUDIENCE: "ghostline-api",
    GHOSTLINE_OIDC_JWKS_URL: "https://issuer.example/jwks",
  };

  it("defaults to production and requires the OIDC settings together", () => {
    expect(() => loadAppOptions({}, dir)).not.toThrow();
    expect(loadAppOptions({}, dir).env).toBe("production");
    expect(() => loadAppOptions({ GHOSTLINE_OIDC_ISSUER: ISSUER_URL }, dir)).toThrow(ConfigError);
  });

  it("builds a remote key source from a valid https configuration", () => {
    const o = loadAppOptions({ ...base, GHOSTLINE_OIDC_MAX_TOKEN_LIFETIME_SECONDS: "900" }, dir);
    expect(o.oidc?.issuer).toBe(ISSUER_URL);
    expect(o.oidc?.maxTokenLifetimeSeconds).toBe(900);
  });

  it("refuses an http JWKS URL, wildcard CORS, origins with paths, and demo mode in development", () => {
    expect(() => loadAppOptions({ ...base, GHOSTLINE_OIDC_JWKS_URL: "http://issuer.example/jwks" }, dir)).toThrow(/https/);
    expect(() => loadAppOptions({ ...base, GHOSTLINE_CORS_ORIGINS: "*" }, dir)).toThrow(ConfigError);
    expect(() => loadAppOptions({ ...base, GHOSTLINE_CORS_ORIGINS: "https://app.example/path" }, dir)).toThrow(ConfigError);
    expect(() => loadAppOptions({ GHOSTLINE_ENV: "development", GHOSTLINE_PUBLIC_DEMO: "1" }, dir)).toThrow(ConfigError);
    expect(() => loadAppOptions({ GHOSTLINE_ENV: "staging" }, dir)).toThrow(ConfigError);
  });

  it("requires a 32-byte token key before Atlassian sign-in is enabled", () => {
    const atl = {
      ATLASSIAN_CLIENT_ID: "c",
      ATLASSIAN_CLIENT_SECRET: "s",
      ATLASSIAN_REDIRECT_URI: "https://app.example/api/integrations/atlassian/callback",
    };
    expect(() => loadAppOptions({ ...base, ...atl }, dir)).toThrow(ConfigError);
    expect(() => loadAppOptions({ ...base, ...atl, GHOSTLINE_TOKEN_KEY: Buffer.alloc(16).toString("base64") }, dir)).toThrow(
      /32 random bytes/,
    );
    const ok = loadAppOptions({ ...base, ...atl, GHOSTLINE_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64") }, dir);
    expect(ok.atlassian?.tokenKey.length).toBe(32);
  });
});

describe("token encryption at rest", () => {
  const key = Buffer.alloc(32, 9);
  const aad = "ws-demo|atlassian|cloud-1";
  it("round-trips and binds the ciphertext to its workspace and connection", () => {
    const envelope = encryptToken(key, "secret-token", aad);
    expect(envelope.startsWith("v1.")).toBe(true);
    expect(envelope).not.toContain("secret-token");
    expect(decryptToken(key, envelope, aad)).toBe("secret-token");
    expect(() => decryptToken(key, envelope, "ws-other|atlassian|cloud-1")).toThrow(/could not be decrypted/);
    expect(() => decryptToken(Buffer.alloc(32, 1), envelope, aad)).toThrow(/could not be decrypted/);
  });
  it("detects tampering", () => {
    const parts = encryptToken(key, "secret-token", aad).split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptToken(key, parts.join("."), aad)).toThrow(/could not be decrypted/);
  });
  it("uses a fresh IV for each encryption", () => {
    expect(encryptToken(key, "same", aad)).not.toBe(encryptToken(key, "same", aad));
  });
  it("rejects a malformed key", () => {
    expect(() => parseTokenKey("not base64!")).toThrow();
    expect(parseTokenKey(Buffer.alloc(32, 3).toString("base64")).length).toBe(32);
  });
});

describe("session tokens without aud (Clerk-style azp)", () => {
  it("accepts a token whose azp is an allowed party, and refuses one whose azp is not", async () => {
    const issuer = await makeIssuer();
    const oidc = {
      issuer: issuer.oidc.issuer,
      authorizedParties: ["https://app.example"],
      getKey: issuer.oidc.getKey,
      maxTokenLifetimeSeconds: 3600,
    };
    const gl = await production(issuer, { oidc });
    try {
      await gl.store.upsertMembership({ workspaceId: "ws-demo", userId: "user-alice", role: "viewer", now: clock() });
      const good = await signToken(issuer, { omitAudience: true, azp: "https://app.example" });
      const bad = await signToken(issuer, { omitAudience: true, azp: "https://evil.example" });
      const missing = await signToken(issuer, { omitAudience: true });
      const ok = await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(good, "ws-demo") });
      expect(ok.statusCode).toBe(200);
      expect((await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(bad, "ws-demo") })).statusCode).toBe(401);
      expect((await gl.app.inject({ method: "GET", url: "/api/overview", headers: bearer(missing, "ws-demo") })).statusCode).toBe(401);
    } finally {
      await gl.close();
    }
  });

  it("refuses a sign-in configuration with neither an audience nor authorized parties", async () => {
    const issuer = await makeIssuer();
    await expect(
      buildApp({
        dbPath: join(tempDir(), "n.sqlite"),
        env: "production",
        oidc: { issuer: issuer.oidc.issuer, getKey: issuer.oidc.getKey, maxTokenLifetimeSeconds: 3600 },
      }),
    ).rejects.toThrow(/needs an audience/);
  });
});
