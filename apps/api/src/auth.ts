import { jwtVerify, type JWTVerifyGetKey } from "jose";
import type { FastifyRequest } from "fastify";
import type { AuthStore } from "@ghostline/storage";

export type Role = "viewer" | "proposer" | "approver" | "executor" | "admin";
export const ROLES: readonly Role[] = ["viewer", "proposer", "approver", "executor", "admin"];

export type PrincipalKind = "development" | "oidc" | "anonymous";

/** Who is calling, and in which workspace. Set once per request by the identity hook; never taken from the body. */
export interface Principal {
  kind: PrincipalKind;
  userId: string;
  /** Null only for an OIDC caller that has not yet chosen a workspace (session listing). */
  workspaceId: string | null;
  roles: readonly Role[];
}

declare module "fastify" {
  interface FastifyRequest {
    principal?: Principal;
  }
}

export interface OidcConfig {
  issuer: string;
  /** Expected "aud" claim. Use this for providers that set it (for example a JWT template). */
  audience?: string;
  /** Allowed "azp" (authorized party) values. Session tokens from Clerk carry azp and usually no aud. */
  authorizedParties?: readonly string[];
  /** Key source. Production uses a remote JWKS; tests inject a local key set. */
  getKey: JWTVerifyGetKey;
  /** Longest accepted token lifetime (exp minus iat). Short lifetimes limit the damage from a stolen token. */
  maxTokenLifetimeSeconds: number;
}

export class AuthError extends Error {
  constructor(
    readonly status: 401 | 403,
    readonly code: "UNAUTHENTICATED" | "FORBIDDEN",
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]{1,8192})$/;

/** Verifies a bearer JWT and returns its subject. Algorithms are fixed; "none" and HMAC are never accepted. */
export async function verifyBearer(token: string, cfg: OidcConfig, now: Date): Promise<string> {
  let payload;
  try {
    ({ payload } = await jwtVerify(token, cfg.getKey, {
      issuer: cfg.issuer,
      ...(cfg.audience ? { audience: cfg.audience } : {}),
      algorithms: ["RS256", "ES256"],
      clockTolerance: 30,
      currentDate: now,
      requiredClaims: ["exp", "iat", "sub"],
    }));
  } catch {
    throw new AuthError(401, "UNAUTHENTICATED", "Invalid credentials");
  }
  const lifetime = Number(payload.exp) - Number(payload.iat);
  if (!Number.isFinite(lifetime) || lifetime <= 0 || lifetime > cfg.maxTokenLifetimeSeconds) {
    throw new AuthError(401, "UNAUTHENTICATED", "Invalid credentials");
  }
  if (cfg.authorizedParties && cfg.authorizedParties.length > 0) {
    if (typeof payload["azp"] !== "string" || !cfg.authorizedParties.includes(payload["azp"])) {
      throw new AuthError(401, "UNAUTHENTICATED", "Invalid credentials");
    }
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 256) {
    throw new AuthError(401, "UNAUTHENTICATED", "Invalid credentials");
  }
  return payload.sub;
}

export interface IdentityContext {
  env: "development" | "production";
  devUsers: Readonly<Record<string, readonly Role[]>>;
  publicDemo: boolean;
  demoWorkspaceId: string;
  oidc?: OidcConfig;
  store: AuthStore;
  now: () => Date;
}

/** GET routes that an anonymous visitor may read in public demo mode. Synthetic data only. */
const PUBLIC_READ = [
  /^\/api\/session$/,
  /^\/api\/overview$/,
  /^\/api\/findings$/,
  /^\/api\/findings\/[^/]+$/,
  /^\/api\/graph$/,
  /^\/api\/audit$/,
  /^\/api\/actions$/,
  /^\/api\/actions\/[^/]+$/,
  /^\/api\/settings$/,
];

export const isPublicRead = (path: string): boolean => PUBLIC_READ.some((re) => re.test(path));

const WORKSPACE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function header(req: FastifyRequest, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === "string" ? v : undefined;
}

/**
 * Resolves the caller. Order: development header (development mode only), anonymous public read (public demo
 * only), then bearer token (verified, then membership checked in the database on every request).
 */
export async function resolvePrincipal(req: FastifyRequest, ctx: IdentityContext): Promise<Principal> {
  const path = req.url.split("?")[0] ?? "";
  const auth = header(req, "authorization");

  if (ctx.env === "development" && auth === undefined) {
    const user = header(req, "x-ghostline-user");
    if (user === undefined || !ctx.devUsers[user]) {
      throw new AuthError(401, "UNAUTHENTICATED", "A known development user header is required");
    }
    return { kind: "development", userId: user, workspaceId: ctx.demoWorkspaceId, roles: ctx.devUsers[user] ?? [] };
  }

  if (auth === undefined) {
    if (ctx.publicDemo && req.method === "GET" && isPublicRead(path)) {
      return { kind: "anonymous", userId: "anonymous", workspaceId: ctx.demoWorkspaceId, roles: [] };
    }
    throw new AuthError(
      401,
      "UNAUTHENTICATED",
      ctx.publicDemo ? "Sign-in is required. The public demo is read-only." : "Sign-in is required",
    );
  }

  if (!ctx.oidc) throw new AuthError(401, "UNAUTHENTICATED", "Token sign-in is not configured on this server");
  const match = BEARER.exec(auth);
  if (!match) throw new AuthError(401, "UNAUTHENTICATED", "Invalid credentials");
  const userId = await verifyBearer(match[1]!, ctx.oidc, ctx.now());

  const requested = header(req, "x-ghostline-workspace");
  if (requested !== undefined && !WORKSPACE_ID.test(requested)) {
    throw new AuthError(403, "FORBIDDEN", "Not a member of this workspace");
  }
  if (requested === undefined) {
    return { kind: "oidc", userId, workspaceId: null, roles: [] };
  }
  const membership = await ctx.store.getMembership(requested, userId);
  // The same message for "no such workspace" and "not a member": nothing about other tenants is disclosed.
  if (!membership) throw new AuthError(403, "FORBIDDEN", "Not a member of this workspace");
  return { kind: "oidc", userId, workspaceId: requested, roles: [membership.role as Role] };
}
