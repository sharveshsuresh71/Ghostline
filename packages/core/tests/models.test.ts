import { describe, it, expect } from "vitest";
import { FindingSchema, IssueSchema } from "../src/index.js";

describe("strict model validation", () => {
  it("rejects a finding with an unknown rule id", () => {
    const r = FindingSchema.safeParse({
      id: "f",
      workspaceId: "w",
      detectorType: "REALITY_GAP",
      ruleId: "XX-999",
      ruleVersion: 1,
      severity: "HIGH",
      status: "OPEN",
      summary: "s",
      explanation: "e",
      confidence: "HIGH",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect(r.success).toBe(false);
  });
  it("rejects unexpected extra fields", () => {
    const r = IssueSchema.safeParse({
      id: "i",
      projectId: "p",
      key: "REL-1",
      summary: "s",
      status: "Done",
      statusCategory: "DONE",
      priority: "HIGH",
      updatedAt: new Date(),
      injected: "x",
    });
    expect(r.success).toBe(false);
  });
});
