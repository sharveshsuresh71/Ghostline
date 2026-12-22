import { describe, expect, it } from "vitest";
import { authMode, base64Url, s256Challenge, subjectOf } from "../src/lib/auth";

describe("PKCE", () => {
  it("matches the RFC 7636 appendix B vector", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    expect(await s256Challenge(verifier)).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
  it("produces unpadded url-safe base64", () => {
    expect(base64Url(new Uint8Array([251, 255, 191]))).toBe("-_-_");
  });
});

describe("auth mode", () => {
  it("refuses the development header in a production build", () => {
    expect(() => authMode({ PROD: true, VITE_AUTH_MODE: "dev" })).toThrow(/not allowed in a production build/);
  });
  it("requires oidc for production when unset", () => {
    expect(() => authMode({ PROD: true })).toThrow(/must be set to oidc/);
  });
  it("allows oidc in production and dev in development", () => {
    expect(authMode({ PROD: true, VITE_AUTH_MODE: "oidc" })).toBe("oidc");
    expect(authMode({ PROD: false })).toBe("dev");
  });
});

describe("subjectOf", () => {
  it("reads sub for display without verifying", () => {
    const payload = Buffer.from(JSON.stringify({ sub: "user_123" })).toString("base64url");
    expect(subjectOf(`h.${payload}.s`)).toBe("user_123");
    expect(subjectOf("garbage")).toBe("");
  });
});
