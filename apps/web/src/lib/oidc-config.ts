import type { OidcClientConfig } from "./auth";

/**
 * Public OIDC client settings from build-time VITE_ variables. Only public identifiers belong here:
 * the client secret never reaches the browser, and PKCE replaces it for this public client.
 */
export interface OidcSettings {
  config: OidcClientConfig | null;
  missing: string[];
}

export function oidcSettings(env: Record<string, unknown> = import.meta.env): OidcSettings {
  const issuer = String(env["VITE_OIDC_ISSUER"] ?? "");
  const clientId = String(env["VITE_OIDC_CLIENT_ID"] ?? "");
  const missing = [
    ...(issuer ? [] : ["VITE_OIDC_ISSUER"]),
    ...(clientId ? [] : ["VITE_OIDC_CLIENT_ID"]),
  ];
  if (missing.length > 0) return { config: null, missing };
  return {
    config: {
      issuer,
      clientId,
      redirectUri: `${window.location.origin}/auth/callback`,
      scope: String(env["VITE_OIDC_SCOPE"] ?? "openid profile email"),
    },
    missing: [],
  };
}
