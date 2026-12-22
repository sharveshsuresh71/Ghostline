/**
 * Browser sign-in using OpenID Connect Authorization Code + PKCE (S256).
 *
 * Mode is chosen at build time with VITE_AUTH_MODE:
 *  - "oidc": real sign-in. Tokens are kept in memory only (never localStorage).
 *  - "dev":  the development identity header. Refused in production builds.
 */

export type AuthMode = "oidc" | "dev";

export interface OidcClientConfig {
  issuer: string;
  clientId: string;
  redirectUri: string;
  scope: string;
}

export function authMode(env: Record<string, unknown> = import.meta.env): AuthMode {
  const raw = String(env["VITE_AUTH_MODE"] ?? "");
  if (raw === "oidc") return "oidc";
  if (raw === "dev") {
    if (env["PROD"]) throw new Error("VITE_AUTH_MODE=dev is not allowed in a production build");
    return "dev";
  }
  // Unset: production requires sign-in; development defaults to the demo header.
  if (env["PROD"]) throw new Error("VITE_AUTH_MODE must be set to oidc for production builds");
  return "dev";
}

const enc = new TextEncoder();

export function base64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomString(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

/** RFC 7636 S256: base64url(SHA-256(verifier)). */
export async function s256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(verifier));
  return base64Url(new Uint8Array(digest));
}

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  end_session_endpoint?: string;
}

async function discover(issuer: string): Promise<Discovery> {
  const res = await fetch(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`, {
    headers: { accept: "application/json" },
    credentials: "omit",
  });
  if (!res.ok) throw new Error(`Identity provider discovery failed (${res.status})`);
  const doc = (await res.json()) as Partial<Discovery>;
  if (!doc.authorization_endpoint || !doc.token_endpoint) throw new Error("Discovery document is incomplete");
  if (!doc.authorization_endpoint.startsWith("https://") && !doc.authorization_endpoint.startsWith("http://localhost")) {
    throw new Error("Authorization endpoint must use https");
  }
  return doc as Discovery;
}

export interface Session {
  accessToken: string;
  expiresAt: number; // epoch ms
  subject: string;
}

const PENDING_KEY = "ghostline.oidc.pending";
let current: Session | null = null;
const listeners = new Set<() => void>();

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit() {
  for (const fn of listeners) fn();
}

export function currentSession(): Session | null {
  if (current && Date.now() >= current.expiresAt - 30_000) {
    current = null;
    sessionStorage.setItem("ghostline.lastReason", "expired");
    emit();
  }
  return current;
}

export function accessToken(): string | null {
  return currentSession()?.accessToken ?? null;
}

/** Start sign-in: stores verifier and state for this tab only, then redirects. */
export async function beginSignIn(cfg: OidcClientConfig): Promise<void> {
  const d = await discover(cfg.issuer);
  const verifier = randomString(48);
  const state = randomString(24);
  const challenge = await s256Challenge(verifier);
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, state, issuer: cfg.issuer }));
  const url = new URL(d.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: cfg.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  window.location.assign(url.toString());
}

/** Finish sign-in on the callback page. Returns false when there is no callback to handle. */
export async function completeSignIn(cfg: OidcClientConfig, search: string): Promise<boolean> {
  const params = new URLSearchParams(search);
  const code = params.get("code");
  const state = params.get("state");
  if (!code && !state) return false;
  const raw = sessionStorage.getItem(PENDING_KEY);
  sessionStorage.removeItem(PENDING_KEY); // single use, even on failure
  if (!raw) throw new Error("No sign-in in progress");
  const pending = JSON.parse(raw) as { verifier: string; state: string; issuer: string };
  if (!code || state !== pending.state) throw new Error("Sign-in response did not match this browser session");
  const d = await discover(cfg.issuer);
  const res = await fetch(d.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: cfg.redirectUri,
      client_id: cfg.clientId,
      code_verifier: pending.verifier,
    }),
    credentials: "omit",
  });
  if (!res.ok) throw new Error(`Token exchange failed (${res.status})`);
  const body = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new Error("Token response had no access token");
  current = {
    accessToken: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 300) * 1000,
    subject: subjectOf(body.access_token),
  };
  emit();
  return true;
}

/** Reads the "sub" claim for display only. The API verifies the signature; the browser never trusts this for access. */
export function claimOf(jwt: string, name: string): string {
  try {
    const part = jwt.split(".")[1] ?? "";
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
    const value = json[name];
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  } catch {
    return "";
  }
}

export function subjectOf(jwt: string): string {
  return claimOf(jwt, "sub");
}

/** True when the build uses Clerk (publishable key present) in sign-in mode. */
export function clerkEnabled(env: Record<string, unknown> = import.meta.env): boolean {
  return authMode(env) === "oidc" && String(env["VITE_CLERK_PUBLISHABLE_KEY"] ?? "") !== "";
}

/** Set by the Clerk bridge, which keeps the session in step with Clerk's short-lived tokens. */
export function setExternalSession(session: Session | null): void {
  current = session;
  emit();
}

let externalSignOut: (() => void | Promise<void>) | null = null;
export function setExternalSignOut(fn: (() => void | Promise<void>) | null): void {
  externalSignOut = fn;
}

export function signOut(): void {
  sessionStorage.removeItem("ghostline.lastReason");
  current = null;
  sessionStorage.removeItem(PENDING_KEY);
  emit();
  if (externalSignOut) void externalSignOut();
}
