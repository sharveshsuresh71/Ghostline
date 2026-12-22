import { describe, it, expect } from "vitest";
import { toDocumentRecord, type ConfluencePage } from "../src/index.js";

const page: ConfluencePage = {
  id: "p1",
  title: "Cutover runbook",
  status: "current",
  spaceId: "S1",
  versionNumber: 4,
  versionCreatedAt: new Date("2026-12-09T08:00:00.000Z"),
  webuiPath: "/spaces/S1/pages/p1",
};
const SITE = "https://example.atlassian.net";

describe("RG-003 approval signal", () => {
  it("never uses the page lifecycle status as an approval status", () => {
    const doc = toDocumentRecord(page, ["cutover"], { mode: "NONE" }, ["10001"], SITE);
    expect(doc.status).toBeUndefined();
    expect(doc.status).not.toBe("current");
  });

  it("with no configured approval signal, approval is unknown rather than assumed", () => {
    expect(toDocumentRecord(page, ["approved"], { mode: "NONE" }, [], SITE).status).toBeUndefined();
  });

  it("with a configured label present, the document is Approved", () => {
    const doc = toDocumentRecord(page, ["cutover", "approved"], { mode: "LABEL", approvedLabel: "approved" }, [], SITE);
    expect(doc.status).toBe("Approved");
  });

  it("with a configured label absent and labels readable, the document is Not approved", () => {
    const doc = toDocumentRecord(page, ["cutover"], { mode: "LABEL", approvedLabel: "approved" }, [], SITE);
    expect(doc.status).toBe("Not approved");
  });

  it("when labels are not permitted to be read, approval stays unknown", () => {
    const doc = toDocumentRecord(page, null, { mode: "LABEL", approvedLabel: "approved" }, [], SITE);
    expect(doc.status).toBeUndefined();
    expect(doc.labels).toEqual([]);
  });

  it("builds a source URL from the site base and the page path, and keeps the version timestamp", () => {
    const doc = toDocumentRecord(page, [], { mode: "NONE" }, ["10001"], SITE);
    expect(doc.sourceUrl).toBe("https://example.atlassian.net/wiki/spaces/S1/pages/p1");
    expect(doc.updatedAt.toISOString()).toBe("2026-12-09T08:00:00.000Z");
    expect(doc.linkedIssueIds).toEqual(["10001"]);
  });
});
