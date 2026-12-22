import { describe, it, expect } from "vitest";
import { validateFinding } from "../src/index.js";
import type { Evidence, Finding } from "../src/index.js";

const now = new Date("2026-12-21T00:00:00Z");
const finding: Finding = {
  id: "f1",
  workspaceId: "ws1",
  detectorType: "REALITY_GAP",
  ruleId: "RG-001",
  ruleVersion: 1,
  severity: "HIGH",
  status: "OPEN",
  summary: "s",
  explanation: "e",
  confidence: "HIGH",
  createdAt: now,
  updatedAt: now,
};
const ev: Evidence = { id: "e1", findingId: "f1", sourceType: "JIRA_ISSUE", sourceId: "REL-1", capturedAt: now };
const ok = { verifiable: true, accessible: true, workspaceId: "ws1" };

describe("validateFinding", () => {
  it("accepts verifiable, accessible, same-workspace evidence", () => {
    expect(validateFinding({ finding, evidence: [ev], probes: { e1: ok } })).toEqual({ valid: true, reasons: [] });
  });
  it("rejects when evidence is missing", () => {
    expect(validateFinding({ finding, evidence: [], probes: {} }).reasons).toContain("MISSING_EVIDENCE");
  });
  it("rejects unverifiable source", () => {
    expect(validateFinding({ finding, evidence: [ev], probes: { e1: { ...ok, verifiable: false } } }).reasons).toContain(
      "UNVERIFIABLE_SOURCE",
    );
  });
  it("rejects inaccessible source (permission)", () => {
    expect(validateFinding({ finding, evidence: [ev], probes: { e1: { ...ok, accessible: false } } }).reasons).toContain(
      "INACCESSIBLE_SOURCE",
    );
  });
  it("rejects evidence from another workspace", () => {
    expect(validateFinding({ finding, evidence: [ev], probes: { e1: { ...ok, workspaceId: "ws2" } } }).reasons).toContain(
      "WORKSPACE_MISMATCH",
    );
  });
  it("rejects unvalidated relationships", () => {
    expect(validateFinding({ finding, evidence: [ev], probes: { e1: ok }, relationshipValidated: false }).reasons).toContain(
      "UNVALIDATED_RELATIONSHIP",
    );
  });
});
