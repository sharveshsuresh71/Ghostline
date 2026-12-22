import type { DocumentRecord } from "@ghostline/core";
import type { ConfluencePage } from "./confluence.js";

/**
 * Explicit configuration for how required documents are approved on a given site.
 *
 * Confluence page `status` (current, draft, archived, trashed) is a lifecycle state, not an approval.
 * It is never used as an approval signal. The only approval signal supported is a label that the site
 * administrator configures. Whether that label means "approved" on a given site is a fact only that
 * administrator can confirm. GHOSTLINE cannot infer it.
 */
export type DocumentApprovalConfig = { mode: "NONE" } | { mode: "LABEL"; approvedLabel: string };

export const DEFAULT_DOCUMENT_APPROVAL: DocumentApprovalConfig = { mode: "NONE" };

/**
 * Maps a Confluence page to a DocumentRecord.
 *  - labels === null (not permitted to read labels): no approval status is recorded. RG-003 cannot fire.
 *  - mode NONE: no approval status is recorded. RG-003 cannot fire.
 *  - mode LABEL: "Approved" if the configured label is present, otherwise "Not approved".
 * The page's lifecycle status is never copied into DocumentRecord.status.
 */
export function toDocumentRecord(
  page: ConfluencePage,
  labels: readonly string[] | null,
  approval: DocumentApprovalConfig,
  linkedIssueIds: readonly string[],
  siteBaseUrl: string,
): DocumentRecord {
  let status: string | undefined;
  if (approval.mode === "LABEL" && labels !== null) {
    status = labels.includes(approval.approvedLabel) ? "Approved" : "Not approved";
  }
  const sourceUrl = page.webuiPath !== undefined ? `${siteBaseUrl}/wiki${page.webuiPath}` : undefined;
  return {
    id: page.id,
    title: page.title,
    ...(status !== undefined ? { status } : {}),
    labels: labels === null ? [] : [...labels],
    linkedIssueIds: [...linkedIssueIds],
    updatedAt: page.versionCreatedAt,
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
  };
}
