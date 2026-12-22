import { ConnectorError } from "./errors.js";
import type { HttpRequest, HttpResponse, Transport } from "./transport.js";

/** Response shape returned by Forge's request helpers (@forge/api). Only the members used here are typed. */
export interface ForgeResponseLike {
  status: number;
  headers: { forEach?: (cb: (value: string, key: string) => void) => void } | Record<string, string>;
  text(): Promise<string>;
}

/**
 * Calls one Atlassian product through Forge's sanctioned request mechanism. The app passes
 * `(path, init) => api.asUser().requestJira(route\`${path}\`, init)` or the Confluence equivalent.
 * Path is relative (no host), because Forge routes requests to the site itself.
 */
export type ForgeProductRequest = (
  path: string,
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string },
) => Promise<ForgeResponseLike>;

/**
 * Transport that routes requests through Forge. Forge supplies authentication itself, so any
 * Authorization header from the HTTP client is dropped and never forwarded. Raw fetch is not used.
 *
 * STATUS: implemented against the documented shape of Forge's request helpers. NOT verified in the
 * Forge runtime. Tests use a stand-in function.
 */
export function forgeTransport(requestProduct: ForgeProductRequest): Transport {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const url = new URL(req.url);
    const path = `${url.pathname}${url.search}`;
    if (!path.startsWith("/")) throw new ConnectorError("BAD_REQUEST", "request path must be absolute");
    const headers: Record<string, string> = { ...req.headers };
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === "authorization") delete headers[name];
    }
    let res: ForgeResponseLike;
    try {
      res = await requestProduct(path, {
        method: req.method,
        headers,
        ...(req.body !== undefined ? { body: req.body } : {}),
      });
    } catch {
      throw new ConnectorError("NETWORK", "platform request failed");
    }
    return { status: res.status, headers: normalizeHeaders(res.headers), body: await res.text() };
  };
}

function normalizeHeaders(h: ForgeResponseLike["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof (h as { forEach?: unknown }).forEach === "function") {
    (h as { forEach: (cb: (v: string, k: string) => void) => void }).forEach((v, k) => {
      out[k.toLowerCase()] = v;
    });
    return out;
  }
  for (const [k, v] of Object.entries(h as Record<string, string>)) out[k.toLowerCase()] = v;
  return out;
}
