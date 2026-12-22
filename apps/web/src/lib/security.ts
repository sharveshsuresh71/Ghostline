/**
 * Source URLs come from source records. A hostile or malformed value must never become a live link.
 * Only http and https are rendered as hrefs; anything else is shown as plain text.
 */
export function safeHref(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    if (url.username !== "" || url.password !== "") return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}
