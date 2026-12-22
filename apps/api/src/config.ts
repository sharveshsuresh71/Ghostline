import { createRemoteJWKSet } from "jose";
import type { AppOptions } from "./app.js";
import { DEFAULT_ATLASSIAN_SCOPES, type AtlassianConfig } from "./atlassian.js";
import { parseTokenKey } from "./token-crypto.js";

/** Environment variables are read here, in one place. Every invalid value fails startup with the variable name. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const requireHttps = (name: string, value: string, allowHttpLocal: boolean): string => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${name} must be a valid URL`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol === "https:" || (allowHttpLocal && url.protocol === "http:" && local)) return value;
  throw new ConfigError(`${name} must use https`);
};

export function loadAppOptions(env: NodeJS.ProcessEnv, dataDir: string): AppOptions {
  const mode = env["GHOSTLINE_ENV"];
  if (mode !== undefined && mode !== "development" && mode !== "production") {
    throw new ConfigError("GHOSTLINE_ENV must be 'development' or 'production'");
  }
  const appEnv = mode === "development" ? "development" : "production";
  const publicDemo = env["GHOSTLINE_PUBLIC_DEMO"] === "1";
  if (publicDemo && appEnv !== "production")
    throw new ConfigError("GHOSTLINE_PUBLIC_DEMO=1 requires GHOSTLINE_ENV to be production or unset");

  const options: AppOptions = {
    dbPath: `${dataDir}/ghostline.sqlite`,
    dataDir,
    env: appEnv,
    publicDemo,
    logger: true,
    rateLimitMax: Number(env["GHOSTLINE_RATE_LIMIT_PER_MINUTE"] ?? 300),
    trustProxy: env["GHOSTLINE_TRUST_PROXY"] === "1",
  };
  if (!Number.isInteger(options.rateLimitMax) || options.rateLimitMax! < 1) {
    throw new ConfigError("GHOSTLINE_RATE_LIMIT_PER_MINUTE must be a positive integer");
  }
  if (env["GHOSTLINE_DATABASE_URL"]) options.databaseUrl = env["GHOSTLINE_DATABASE_URL"];

  const origins = (env["GHOSTLINE_CORS_ORIGINS"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (origins.includes("*")) throw new ConfigError("GHOSTLINE_CORS_ORIGINS must not contain *");
  if (origins.length > 0) {
    options.corsOrigins = origins.map((o) => {
      let url: URL;
      try {
        url = new URL(o);
      } catch {
        throw new ConfigError(`GHOSTLINE_CORS_ORIGINS entry is not a valid URL: ${o}`);
      }
      if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
        throw new ConfigError(`GHOSTLINE_CORS_ORIGINS entry must be exactly an origin: ${o}`);
      }
      requireHttps("GHOSTLINE_CORS_ORIGINS", url.origin, appEnv === "development");
      return url.origin;
    });
  }

  const issuer = env["GHOSTLINE_OIDC_ISSUER"];
  const audience = env["GHOSTLINE_OIDC_AUDIENCE"];
  const jwks = env["GHOSTLINE_OIDC_JWKS_URL"];
  const parties = (env["GHOSTLINE_OIDC_AUTHORIZED_PARTIES"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (issuer || audience || jwks || parties.length > 0) {
    if (!issuer || !jwks) {
      throw new ConfigError("GHOSTLINE_OIDC_ISSUER and GHOSTLINE_OIDC_JWKS_URL must be set together");
    }
    if (!audience && parties.length === 0) {
      throw new ConfigError("Set GHOSTLINE_OIDC_AUDIENCE, GHOSTLINE_OIDC_AUTHORIZED_PARTIES or both");
    }
    for (const p of parties) requireHttps("GHOSTLINE_OIDC_AUTHORIZED_PARTIES", p, appEnv === "development");
    const maxLife = Number(env["GHOSTLINE_OIDC_MAX_TOKEN_LIFETIME_SECONDS"] ?? 3600);
    if (!Number.isInteger(maxLife) || maxLife < 60 || maxLife > 86_400) {
      throw new ConfigError("GHOSTLINE_OIDC_MAX_TOKEN_LIFETIME_SECONDS must be between 60 and 86400");
    }
    options.oidc = {
      issuer,
      ...(audience ? { audience } : {}),
      ...(parties.length > 0 ? { authorizedParties: parties } : {}),
      getKey: createRemoteJWKSet(new URL(requireHttps("GHOSTLINE_OIDC_JWKS_URL", jwks, false))),
      maxTokenLifetimeSeconds: maxLife,
    };
  }

  if (env["ATLASSIAN_CLIENT_ID"] || env["ATLASSIAN_CLIENT_SECRET"]) {
    if (publicDemo) throw new ConfigError("Public demo mode must not be configured with Atlassian credentials");
    const key = env["GHOSTLINE_TOKEN_KEY"];
    const missing = [
      ["ATLASSIAN_CLIENT_ID", env["ATLASSIAN_CLIENT_ID"]],
      ["ATLASSIAN_CLIENT_SECRET", env["ATLASSIAN_CLIENT_SECRET"]],
      ["ATLASSIAN_REDIRECT_URI", env["ATLASSIAN_REDIRECT_URI"]],
      ["GHOSTLINE_TOKEN_KEY", key],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missing.length > 0) {
      throw new ConfigError(
        `Atlassian sign-in is partly configured. Missing: ${missing.join(", ")}. Set all four, or remove ATLASSIAN_CLIENT_ID and ATLASSIAN_CLIENT_SECRET for the public demo.`,
      );
    }
    const atlassian: AtlassianConfig = {
      clientId: env["ATLASSIAN_CLIENT_ID"]!,
      clientSecret: env["ATLASSIAN_CLIENT_SECRET"]!,
      redirectUri: requireHttps("ATLASSIAN_REDIRECT_URI", env["ATLASSIAN_REDIRECT_URI"]!, false),
      authBase: "https://auth.atlassian.com",
      apiBase: "https://api.atlassian.com",
      scopes: env["ATLASSIAN_SCOPES"] ?? DEFAULT_ATLASSIAN_SCOPES,
      tokenKey: parseTokenKey(key!),
    };
    options.atlassian = atlassian;
  }

  if (env["GHOSTLINE_BOOTSTRAP_ADMIN_SUBJECT"]) options.bootstrapAdminSubject = env["GHOSTLINE_BOOTSTRAP_ADMIN_SUBJECT"];
  return options;
}
