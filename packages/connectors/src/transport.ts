import { ConnectorError } from "./errors.js";

export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** Sends one HTTP request. Tests inject a transport that points at a local fake server. */
export type Transport = (req: HttpRequest) => Promise<HttpResponse>;

/**
 * Default transport on Node's fetch. Redirects are refused, so credentials cannot be forwarded to another host.
 * The timeout is enforced with an AbortSignal.
 */
export const fetchTransport: Transport = async (req) => {
  let res: Response;
  try {
    res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      ...(req.body !== undefined ? { body: req.body } : {}),
      signal: AbortSignal.timeout(req.timeoutMs),
      redirect: "error",
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") throw new ConnectorError("TIMEOUT", "request timed out");
    throw new ConnectorError("NETWORK", "network request failed");
  }
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  let body: string;
  try {
    body = await res.text();
  } catch {
    throw new ConnectorError("TIMEOUT", "response body was not received in time");
  }
  return { status: res.status, headers, body };
};

/** Retry-After in seconds, as the Atlassian APIs send it. Invalid values are ignored. */
export function parseRetryAfterMs(headers: Readonly<Record<string, string>>): number | undefined {
  const raw = headers["retry-after"];
  if (raw === undefined) return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.round(seconds * 1000);
}
