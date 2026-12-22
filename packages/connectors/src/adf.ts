/** Atlassian Document Format helpers. Comments in Jira Cloud v3 are ADF documents. */

export function textToAdf(text: string): Record<string, unknown> {
  return {
    type: "doc",
    version: 1,
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** Flattens ADF to plain text, depth-limited so a hostile document cannot exhaust the stack. */
export function adfToText(node: unknown, depth = 0): string {
  if (depth > 50 || node === null || typeof node !== "object") return "";
  const n = node as { text?: unknown; content?: unknown };
  const own = typeof n.text === "string" ? n.text : "";
  const children = Array.isArray(n.content) ? n.content.map((c) => adfToText(c, depth + 1)).join("") : "";
  return own + children;
}
