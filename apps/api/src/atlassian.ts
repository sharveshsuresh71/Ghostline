import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { summarize, type AuthStore, type OAuthConnectionRecord } from "@ghostline/storage";
import { decryptToken, encryptToken } from "./token-crypto.js";
import type { Principal, Role } from "./auth.js";

export const ATLASSIAN_PROVIDER = "atlassian";

/** Scopes requested by default. Confirm them against the OAuth app configured in the Atlassian developer console. */
export const DEFAULT_ATLASSIAN_SCOPES = "read:jira-work read:confluence-content.all read:confluence-space.summary offline_access";

export interface AtlassianConfig {
  clientId: string;
  clientSecret: string;
  /** Must match a redirect URI registered on the Atlassian OAuth app exactly. */
  redirectUri: string;
  authBase: string;
  apiBase: string;
  scopes: string;
  tokenKey: Buffer;
  /** Tests only. Permits http on 127.0.0.1 or localhost. Never set in production configuration. */
  allowLoopbackHttp?: boolean;
  stateTtlMs?: number;
  /** Timeout for each call to Atlassian. */
  requestTimeoutMs?: number;
}

export class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "OAuthError";
  }
}

function checkUrl(name: string, value: string, allowLoopbackHttp: boolean | undefined): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OAuthError(500, "NOT_CONFIGURED", `${name} is not a valid URL`);
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol === "https:") return;
  if (url.protocol === "http:" && loopback && allowLoopbackHttp) return;
  throw new OAuthError(500, "NOT_CONFIGURED", `${name} must use https`);
}

export function validateAtlassianConfig(cfg: AtlassianConfig): void {
  checkUrl("ATLASSIAN_REDIRECT_URI", cfg.redirectUri, cfg.allowLoopbackHttp);
  checkUrl("Atlassian authorization base", cfg.authBase, cfg.allowLoopbackHttp);
  checkUrl("Atlassian API base", cfg.apiBase, cfg.allowLoopbackHttp);
  if (cfg.tokenKey.length !== 32) throw new OAuthError(500, "NOT_CONFIGURED", "The token key must be 32 bytes");
}

/** PKCE (RFC 7636) S256 pair. The verifier is stored server-side and never returned to the browser. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function buildAuthorizeUrl(cfg: AtlassianConfig, state: string, challenge: string): string {
  const u = new URL("/authorize", cfg.authBase);
  u.searchParams.set("audience", "api.atlassian.com");
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("scope", cfg.scopes);
  u.searchParams.set("redirect_uri", cfg.redirectUri);
  u.searchParams.set("state", state);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return u.toString();
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number;
  scope: string;
}

export interface ResourceSite {
  id: string;
  url: string;
  name: string;
  scopes: string[];
}

type Fetch = typeof fetch;

async function postJson(cfg: AtlassianConfig, fetchImpl: Fetch, url: string, body: Record<string, string>): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(cfg.requestTimeoutMs ?? 10_000),
    });
  } catch {
    throw new OAuthError(502, "UPSTREAM_UNAVAILABLE", "Atlassian could not be reached");
  }
  if (!res.ok) {
    // The upstream body is never forwarded: it can echo parts of the request.
    throw new OAuthError(res.status === 400 || res.status === 401 ? 400 : 502, "UPSTREAM_REJECTED", "Atlassian rejected the request");
  }
  try {
    return await res.json();
  } catch {
    throw new OAuthError(502, "UPSTREAM_MALFORMED", "Atlassian returned an unexpected response");
  }
}

function parseTokens(raw: unknown): TokenSet {
  const r = raw as Record<string, unknown>;
  if (typeof r?.["access_token"] !== "string" || typeof r?.["expires_in"] !== "number") {
    throw new OAuthError(502, "UPSTREAM_MALFORMED", "Atlassian returned an unexpected response");
  }
  return {
    accessToken: r["access_token"],
    refreshToken: typeof r["refresh_token"] === "string" ? r["refresh_token"] : null,
    expiresInSeconds: r["expires_in"],
    scope: typeof r["scope"] === "string" ? r["scope"] : "",
  };
}

export async function exchangeCode(
  cfg: AtlassianConfig,
  code: string,
  verifier: string,
  redirectUri: string,
  fetchImpl: Fetch = fetch,
): Promise<TokenSet> {
  const raw = await postJson(cfg, fetchImpl, new URL("/oauth/token", cfg.authBase).toString(), {
    grant_type: "authorization_code",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  return parseTokens(raw);
}

export async function refreshTokens(cfg: AtlassianConfig, refreshToken: string, fetchImpl: Fetch = fetch): Promise<TokenSet> {
  const raw = await postJson(cfg, fetchImpl, new URL("/oauth/token", cfg.authBase).toString(), {
    grant_type: "refresh_token",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    refresh_token: refreshToken,
  });
  return parseTokens(raw);
}

export async function listSites(cfg: AtlassianConfig, accessToken: string, fetchImpl: Fetch = fetch): Promise<ResourceSite[]> {
  let res: Response;
  try {
    res = await fetchImpl(new URL("/oauth/token/accessible-resources", cfg.apiBase).toString(), {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(cfg.requestTimeoutMs ?? 10_000),
    });
  } catch {
    throw new OAuthError(502, "UPSTREAM_UNAVAILABLE", "Atlassian could not be reached");
  }
  if (!res.ok) throw new OAuthError(502, "UPSTREAM_REJECTED", "Atlassian did not list accessible sites");
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    throw new OAuthError(502, "UPSTREAM_MALFORMED", "Atlassian returned an unexpected response");
  }
  if (!Array.isArray(raw)) throw new OAuthError(502, "UPSTREAM_MALFORMED", "Atlassian returned an unexpected response");
  return raw
    .filter((s): s is Record<string, unknown> => typeof s === "object" && s !== null)
    .filter((s) => typeof s["id"] === "string" && typeof s["url"] === "string")
    .map((s) => ({
      id: s["id"] as string,
      url: s["url"] as string,
      name: typeof s["name"] === "string" ? s["name"] : (s["url"] as string),
      scopes: Array.isArray(s["scopes"]) ? (s["scopes"] as unknown[]).filter((x): x is string => typeof x === "string") : [],
    }));
}

export interface AtlassianRouteDeps {
  cfg: AtlassianConfig | undefined;
  store: AuthStore;
  now: () => Date;
  fetchImpl?: Fetch;
  principalOf: (req: FastifyRequest) => Principal;
  /** Returns true when the caller holds one of the roles. Sends nothing itself. */
  hasRole: (req: FastifyRequest, roles: readonly Role[]) => boolean;
  audit: (
    workspaceId: string,
    actorId: string,
    actionType: string,
    outcome: "SUCCESS" | "FAILURE" | "REJECTED" | "DENIED",
    targetId: string,
    metadata: Record<string, unknown>,
  ) => Promise<void>;
  sendError: (reply: FastifyReply, err: unknown) => FastifyReply;
}

const MANAGE: readonly Role[] = ["approver", "admin"];

/** Maps token and OAuth errors to responses that reveal nothing about tokens or upstream bodies. */
function oauthError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof OAuthError) return reply.code(err.status).send({ error: err.code, message: err.message });
  if (err instanceof Error && err.name === "TokenCryptoError")
    return reply.code(500).send({ error: "TOKEN_UNREADABLE", message: "Stored credentials could not be read. Reconnect the site." });
  throw err;
}

export function registerAtlassianRoutes(app: FastifyInstance, d: AtlassianRouteDeps): void {
  const fetchImpl = d.fetchImpl ?? fetch;
  const requireConfig = (reply: FastifyReply): AtlassianConfig | null => {
    if (!d.cfg) {
      void reply.code(503).send({ error: "NOT_CONFIGURED", message: "Atlassian sign-in is not configured on this server" });
      return null;
    }
    return d.cfg;
  };

  app.post("/api/integrations/atlassian/authorize", async (req, reply) => {
    const p = d.principalOf(req);
    if (!d.hasRole(req, MANAGE)) return reply.code(403).send({ error: "FORBIDDEN", message: "Only approvers can connect Atlassian sites" });
    const cfg = requireConfig(reply);
    if (!cfg) return reply;
    const workspaceId = p.workspaceId!;
    const state = randomBytes(32).toString("base64url");
    const { verifier, challenge } = pkcePair();
    const now = d.now();
    const expiresAt = new Date(now.getTime() + (cfg.stateTtlMs ?? 10 * 60_000));
    await d.store.createOAuthState({
      state,
      workspaceId,
      userId: p.userId,
      codeVerifier: verifier,
      redirectUri: cfg.redirectUri,
      now,
      expiresAt,
    });
    await d.audit(workspaceId, p.userId, "ATLASSIAN_OAUTH_STARTED", "SUCCESS", workspaceId, {});
    return { authorizationUrl: buildAuthorizeUrl(cfg, state, challenge), expiresAt: expiresAt.toISOString() };
  });

  // Unauthenticated by design: the browser arrives here by redirect. Authority comes from the single-use state,
  // which is bound to the workspace and user, and from a membership check made at this moment.
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    "/api/integrations/atlassian/callback",
    async (req, reply) => {
      const cfg = requireConfig(reply);
      if (!cfg) return reply;
      const { code, state, error } = req.query;
      const now = d.now();
      const refuse = () =>
        reply.code(400).send({ error: "CALLBACK_REJECTED", message: "The Atlassian sign-in could not be completed. Start again." });
      if (typeof state !== "string" || state.length === 0 || state.length > 256) return refuse();
      const record = await d.store.consumeOAuthState(state, now);
      // An unknown, expired or reused state has no workspace to audit against, so it is refused without a record.
      if (!record) return refuse();
      const rejected = async (reason: string) => {
        await d.audit(record.workspaceId, record.userId, "ATLASSIAN_CALLBACK_REJECTED", "REJECTED", ATLASSIAN_PROVIDER, { reason });
        return refuse();
      };
      if (error !== undefined || typeof code !== "string" || code.length === 0 || code.length > 2048) {
        return rejected("provider-error-or-missing-code");
      }
      const member = await d.store.getMembership(record.workspaceId, record.userId);
      if (!member || !MANAGE.includes(member.role as Role)) return rejected("initiator-no-longer-authorised");
      try {
        const tokens = await exchangeCode(cfg, code, record.codeVerifier, record.redirectUri, fetchImpl);
        const sites = await listSites(cfg, tokens.accessToken, fetchImpl);
        const expiresAt = new Date(now.getTime() + tokens.expiresInSeconds * 1000);
        for (const site of sites) {
          const aad = `${record.workspaceId}|${ATLASSIAN_PROVIDER}|${site.id}`;
          await d.store.upsertConnection({
            id: randomUUID(),
            workspaceId: record.workspaceId,
            provider: ATLASSIAN_PROVIDER,
            cloudId: site.id,
            siteUrl: site.url,
            accessTokenEnc: encryptToken(cfg.tokenKey, tokens.accessToken, aad),
            refreshTokenEnc: tokens.refreshToken ? encryptToken(cfg.tokenKey, tokens.refreshToken, aad) : null,
            accessExpiresAt: expiresAt,
            scopes: tokens.scope || cfg.scopes,
            connectedBy: record.userId,
            now,
          });
        }
        await d.audit(record.workspaceId, record.userId, "ATLASSIAN_CONNECTED", "SUCCESS", ATLASSIAN_PROVIDER, {
          sites: sites.map((s) => s.id),
        });
        const connections = await d.store.listConnections(record.workspaceId, ATLASSIAN_PROVIDER);
        return { connected: connections.filter((c) => !c.revokedAt).map((c) => summarize(c)) };
      } catch (err) {
        await d.audit(record.workspaceId, record.userId, "ATLASSIAN_CONNECT_FAILED", "FAILURE", ATLASSIAN_PROVIDER, {
          reason: err instanceof OAuthError ? err.code : "UNEXPECTED",
        });
        return oauthError(reply, err);
      }
    },
  );

  app.get("/api/integrations/atlassian", async (req) => {
    const p = d.principalOf(req);
    const list = await d.store.listConnections(p.workspaceId!, ATLASSIAN_PROVIDER);
    return { items: list.map((c) => summarize(c)), total: list.length };
  });

  const loadOwn = async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply): Promise<OAuthConnectionRecord | null> => {
    const c = await d.store.getConnection(d.principalOf(req).workspaceId!, req.params.id);
    if (!c) {
      void reply.code(404).send({ error: "NOT_FOUND", message: "Connection not found" });
      return null;
    }
    return c;
  };

  app.post<{ Params: { id: string } }>("/api/integrations/atlassian/connections/:id/refresh", async (req, reply) => {
    const p = d.principalOf(req);
    if (!d.hasRole(req, MANAGE)) return reply.code(403).send({ error: "FORBIDDEN", message: "Only approvers can refresh connections" });
    const cfg = requireConfig(reply);
    if (!cfg) return reply;
    const conn = await loadOwn(req, reply);
    if (!conn) return reply;
    if (conn.revokedAt || !conn.refreshTokenEnc) {
      return reply
        .code(409)
        .send({ error: "RECONNECT_REQUIRED", message: "This connection has no refresh credential. Connect the site again." });
    }
    const aad = `${conn.workspaceId}|${conn.provider}|${conn.cloudId}`;
    try {
      const refresh = decryptToken(cfg.tokenKey, conn.refreshTokenEnc, aad);
      const tokens = await refreshTokens(cfg, refresh, fetchImpl);
      const now = d.now();
      // Atlassian rotates refresh tokens. The new one replaces the old one; if none is returned, the old one is kept.
      await d.store.updateConnectionTokens({
        workspaceId: conn.workspaceId,
        id: conn.id,
        accessTokenEnc: encryptToken(cfg.tokenKey, tokens.accessToken, aad),
        refreshTokenEnc: encryptToken(cfg.tokenKey, tokens.refreshToken ?? refresh, aad),
        accessExpiresAt: new Date(now.getTime() + tokens.expiresInSeconds * 1000),
        now,
      });
      await d.audit(conn.workspaceId, p.userId, "ATLASSIAN_TOKEN_REFRESHED", "SUCCESS", conn.cloudId, {});
      const fresh = await d.store.getConnection(conn.workspaceId, conn.id);
      return { connection: fresh ? summarize(fresh) : null };
    } catch (err) {
      if (err instanceof OAuthError && err.code === "UPSTREAM_REJECTED") {
        // The refresh credential is no longer accepted. Revoke locally so that nothing keeps trying with it.
        await d.store.revokeConnection(conn.workspaceId, conn.id, d.now());
        await d.audit(conn.workspaceId, p.userId, "ATLASSIAN_REFRESH_FAILED", "FAILURE", conn.cloudId, {});
        return reply
          .code(409)
          .send({ error: "RECONNECT_REQUIRED", message: "Atlassian no longer accepts this connection. Connect the site again." });
      }
      return oauthError(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>("/api/integrations/atlassian/connections/:id/revoke", async (req, reply) => {
    const p = d.principalOf(req);
    if (!d.hasRole(req, MANAGE)) return reply.code(403).send({ error: "FORBIDDEN", message: "Only approvers can disconnect sites" });
    const conn = await loadOwn(req, reply);
    if (!conn) return reply;
    // Local revocation only: stored tokens are erased. Removing the app in Atlassian is a separate, manual step.
    const changed = await d.store.revokeConnection(conn.workspaceId, conn.id, d.now());
    await d.audit(conn.workspaceId, p.userId, "ATLASSIAN_REVOKED", changed ? "SUCCESS" : "REJECTED", conn.cloudId, {
      remoteRevocation: false,
    });
    return { revoked: changed, remoteRevocation: false };
  });
}
