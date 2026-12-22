export type ConnectorErrorKind =
  | "AUTH"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "BAD_REQUEST"
  | "RATE_LIMITED"
  | "SERVER"
  | "TIMEOUT"
  | "NETWORK"
  | "MALFORMED";

/**
 * Kinds for which the source definitively did not apply a write. Anything else may or may not have
 * been applied and must be treated as an unknown outcome.
 */
const DEFINITELY_NOT_APPLIED: ReadonlySet<ConnectorErrorKind> = new Set(["AUTH", "FORBIDDEN", "NOT_FOUND", "BAD_REQUEST", "RATE_LIMITED"]);

/**
 * Messages never include record content, keys, summaries or response bodies. Only the category is exposed,
 * so an inaccessible record cannot be inferred from an error.
 */
export class ConnectorError extends Error {
  readonly definitelyNotApplied: boolean;
  constructor(
    readonly kind: ConnectorErrorKind,
    message: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ConnectorError";
    this.definitelyNotApplied = DEFINITELY_NOT_APPLIED.has(kind);
  }
}

export function malformed(where: string): ConnectorError {
  return new ConnectorError("MALFORMED", `unexpected response shape at ${where}`);
}
