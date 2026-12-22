const KEY_PATTERN = /\b([A-Z][A-Z0-9_]*)-(\d+)\b/g;

/**
 * Extracts issue-key references whose project prefix is a known project key.
 * Plain text such as "UTF-8" is ignored because "UTF" is not a project key.
 * Returns sorted, unique keys.
 */
export function extractIssueKeys(text: string, projectKeys: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(KEY_PATTERN)) {
    const prefix = match[1];
    const number = match[2];
    if (prefix !== undefined && number !== undefined && projectKeys.has(prefix)) {
      found.add(`${prefix}-${number}`);
    }
  }
  return [...found].sort();
}
