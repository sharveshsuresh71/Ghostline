import { ConnectorError } from "./errors.js";
import { fetchTransport, parseRetryAfterMs, type HttpResponse, type Transport } from "./transport.js";

export interface HttpClientOptions {
  /** Site root, for example https://example.atlassian.net. Plain http is allowed only for loopback test servers. */
  baseUrl: string;
  /** Full Authorization header value. Never logged. */
  authHeader: string;
  transport?: Transport;
  timeoutMs?: number;
  /** Retries apply to idempotent reads only. */
  maxRetries?: number;
  maxBackoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /**
   * True only for reads. Writes are never retried here: a failed write is reported as an unknown
   * outcome so that the caller reconciles before deciding anything.
   */
  idempotent: boolean;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function validateBaseUrl(raw: string): URL {
  const url = new URL(raw);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new ConnectorError("BAD_REQUEST", "base URL must use https");
  }
  if (url.username !== "" || url.password !== "") throw new ConnectorError("BAD_REQUEST", "base URL must not contain credentials");
  return url;
}

/**
 * HTTP client with error classification, Retry-After handling, bounded exponential backoff for reads,
 * and a same-origin guard so that a server-supplied link cannot send credentials elsewhere.
 */
export class HttpClient {
  private readonly base: URL;
  private readonly transport: Transport;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxBackoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: HttpClientOptions) {
    this.base = validateBaseUrl(options.baseUrl);
    this.transport = options.transport ?? fetchTransport;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.maxBackoffMs = options.maxBackoffMs ?? 5_000;
    this.sleep = options.sleep ?? defaultSleep;
  }

  get origin(): string {
    return this.base.origin;
  }

  private backoff(attempt: number): number {
    return Math.min(this.maxBackoffMs, 250 * 2 ** (attempt - 1));
  }

  async request(method: "GET" | "POST", path: string, opts: RequestOptions): Promise<unknown> {
    if (!path.startsWith("/")) throw new ConnectorError("BAD_REQUEST", "request path must be absolute");
    const url = new URL(path, this.base);
    if (url.origin !== this.origin) throw new ConnectorError("BAD_REQUEST", "cross-origin request refused");
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      Authorization: this.options.authHeader,
      Accept: "application/json",
    };
    const body = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    for (let attempt = 1; ; attempt++) {
      const canRetry = opts.idempotent && attempt <= this.maxRetries;
      let res: HttpResponse;
      try {
        res = await this.transport({
          method,
          url: url.toString(),
          headers,
          timeoutMs: this.timeoutMs,
          ...(body !== undefined ? { body } : {}),
        });
      } catch (err) {
        const e = err instanceof ConnectorError ? err : new ConnectorError("NETWORK", "request failed");
        if (canRetry && (e.kind === "TIMEOUT" || e.kind === "NETWORK")) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw e;
      }

      if (res.status === 429) {
        const retryAfter = parseRetryAfterMs(res.headers);
        if (canRetry) {
          await this.sleep(Math.min(retryAfter ?? this.backoff(attempt), this.maxBackoffMs));
          continue;
        }
        throw new ConnectorError("RATE_LIMITED", "rate limited by source", 429, retryAfter);
      }
      if (res.status >= 500) {
        if (canRetry) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw new ConnectorError("SERVER", `source returned ${res.status}`, res.status);
      }
      if (res.status === 401) throw new ConnectorError("AUTH", "authentication failed", 401);
      if (res.status === 403) throw new ConnectorError("FORBIDDEN", "access denied", 403);
      if (res.status === 404) throw new ConnectorError("NOT_FOUND", "not found or not visible", 404);
      if (res.status >= 400) throw new ConnectorError("BAD_REQUEST", `source rejected request (${res.status})`, res.status);

      if (res.body.trim() === "") return undefined;
      try {
        return JSON.parse(res.body) as unknown;
      } catch {
        throw new ConnectorError("MALFORMED", "response was not valid JSON", res.status);
      }
    }
  }
}
