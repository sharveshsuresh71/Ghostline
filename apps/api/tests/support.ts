import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK, type KeyLike } from "jose";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OidcConfig } from "../src/auth.js";

export const ISSUER = "https://issuer.test.example";
export const AUDIENCE = "ghostline-api";

export interface TestIssuer {
  privateKey: KeyLike;
  kid: string;
  oidc: OidcConfig;
}

/** A local RSA key pair acting as the identity provider. Its public key is served through a local key set. */
export async function makeIssuer(): Promise<TestIssuer> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const kid = "test-key-1";
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" };
  return {
    privateKey,
    kid,
    oidc: { issuer: ISSUER, audience: AUDIENCE, getKey: createLocalJWKSet({ keys: [jwk] }), maxTokenLifetimeSeconds: 3600 },
  };
}

export interface TokenOptions {
  sub?: string;
  iss?: string;
  aud?: string;
  /** Seconds since epoch. Defaults to now. */
  iat?: number;
  /** Seconds since epoch. Defaults to iat + 600. */
  exp?: number;
  /** Set to null to omit the aud claim entirely (session tokens such as Clerk's). */
  omitAudience?: boolean;
  azp?: string;
}

export async function signToken(issuer: TestIssuer, o: TokenOptions = {}): Promise<string> {
  const iat = o.iat ?? Math.floor(Date.now() / 1000);
  const exp = o.exp ?? iat + 600;
  const claims: Record<string, unknown> = o.azp === undefined ? {} : { azp: o.azp };
  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: issuer.kid })
    .setIssuer(o.iss ?? ISSUER)
    .setSubject(o.sub ?? "user-alice")
    .setIssuedAt(iat)
    .setExpirationTime(exp);
  if (!o.omitAudience) jwt.setAudience(o.aud ?? AUDIENCE);
  return jwt.sign(issuer.privateKey);
}

/** An unsigned token with alg "none". Must always be refused. */
export function unsignedToken(sub = "user-alice"): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({ iss: ISSUER, aud: AUDIENCE, sub, iat: now, exp: now + 600 })}.`;
}

/** An HS256 token keyed with a shared secret. Algorithm confusion attacks must be refused. */
export function hmacToken(sub = "user-alice"): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ iss: ISSUER, aud: AUDIENCE, sub, iat: now, exp: now + 600 });
  const sig = createHash("sha256").update(`${head}.${body}.secret`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "gl-test-"));
}

/** Records what the fake Atlassian server saw, so tests can assert on the exact requests. */
export interface FakeAtlassian {
  server: Server;
  base: string;
  /** Set by the test to the PKCE challenge that the authorization URL carried. */
  expectedChallenge: string | null;
  requests: Array<{ path: string; body?: Record<string, unknown>; auth?: string }>;
  /** Refresh credentials the server will accept, and the access tokens it issues. */
  close(): Promise<void>;
}

const sha256b64url = (s: string) => createHash("sha256").update(s).digest("base64url");

export async function startFakeAtlassian(): Promise<FakeAtlassian> {
  const fake: FakeAtlassian = {
    server: undefined as unknown as Server,
    base: "",
    expectedChallenge: null,
    requests: [],
    close: async () => undefined,
  };

  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      let data = "";
      req.on("data", (c: Buffer) => (data += c.toString("utf8")));
      req.on("end", () => resolve(data));
    });

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  fake.server = createServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    const auth = req.headers["authorization"];
    if (req.method === "POST" && path === "/oauth/token") {
      const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
      fake.requests.push({ path, body });
      if (body["grant_type"] === "authorization_code") {
        if (body["code"] === "server-error") return send(res, 500, { error: "boom", internal: "stack-trace-here" });
        if (body["code"] !== "good-code") return send(res, 400, { error: "invalid_grant", echo: "secret-echo-xyz" });
        if (typeof body["code_verifier"] !== "string" || sha256b64url(body["code_verifier"]) !== fake.expectedChallenge) {
          return send(res, 400, { error: "invalid_grant", reason: "pkce" });
        }
        if (body["redirect_uri"] !== "https://app.example/api/integrations/atlassian/callback") {
          return send(res, 400, { error: "invalid_grant", reason: "redirect_uri" });
        }
        return send(res, 200, { access_token: "AT-1", refresh_token: "RT-1", expires_in: 3600, scope: "read:jira-work offline_access" });
      }
      if (body["grant_type"] === "refresh_token") {
        if (body["refresh_token"] === "RT-1") return send(res, 200, { access_token: "AT-2", refresh_token: "RT-2", expires_in: 3600 });
        return send(res, 400, { error: "invalid_grant", echo: "rt-secret" });
      }
      return send(res, 400, { error: "unsupported_grant_type" });
    }
    if (req.method === "GET" && path === "/oauth/token/accessible-resources") {
      fake.requests.push({ path, ...(typeof auth === "string" ? { auth } : {}) });
      if (auth !== "Bearer AT-1" && auth !== "Bearer AT-2") return send(res, 401, { error: "unauthorized" });
      return send(res, 200, [
        { id: "cloud-1", url: "https://acme.atlassian.net", name: "Acme", scopes: ["read:jira-work"] },
        { id: "cloud-2", url: "https://beta.atlassian.net", name: "Beta", scopes: ["read:confluence-content.all"] },
      ]);
    }
    send(res, 404, { error: "not_found" });
  });

  await new Promise<void>((resolve) => fake.server.listen(0, "127.0.0.1", () => resolve()));
  const port = (fake.server.address() as { port: number }).port;
  fake.base = `http://127.0.0.1:${port}`;
  fake.close = () => new Promise<void>((resolve) => fake.server.close(() => resolve()));
  return fake;
}
