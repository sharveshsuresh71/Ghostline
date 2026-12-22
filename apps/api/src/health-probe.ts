/**
 * Container health probe logic. Healthy means the API answers /api/health with HTTP 200 and status "ok".
 * Kept free of side effects so tests can call it against a real listening server.
 */
export async function probe(url: string, timeoutMs = 2500): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const body = (await res.json()) as { status?: unknown };
    return body.status === "ok";
  } catch {
    return false;
  }
}
