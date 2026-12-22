// Synthetic fixtures only. No real Atlassian data.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Action, AuditEvent, Evidence, Finding, Relationship } from "@ghostline/core";

export const T0 = new Date("2026-12-21T10:00:00.123Z");
export const T1 = new Date("2026-12-21T10:05:00.456Z");

export function tempDbPath(): string {
  return join(mkdtempSync(join(tmpdir(), "ghostline-")), "ghostline.sqlite");
}

export function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "RG-001:r1",
    workspaceId: "ws-a",
    detectorType: "REALITY_GAP",
    ruleId: "RG-001",
    ruleVersion: 1,
    severity: "HIGH",
    status: "OPEN",
    summary: "Release REL-1 is Ready with an open review",
    explanation: "Synthetic explanation. Line one\r\nLine two with unicode: héllo ✓",
    confidence: "HIGH",
    createdAt: T0,
    updatedAt: T0,
    lastVerifiedAt: T0,
    ...overrides,
  };
}

export function evidence(findingId: string, overrides: Partial<Evidence> = {}): Evidence {
  return {
    id: `${findingId}#s1@12-48`,
    findingId,
    sourceType: "JIRA_COMMENT",
    sourceId: "s1",
    sourceUrl: "https://example.atlassian.net/browse/SEC-7?focusedCommentId=10001",
    excerpt: "We are blocked on the vendor\r\n API key.  ",
    location: { field: "comment", start: 12, end: 48 },
    sourceUpdatedAt: T0,
    capturedAt: T1,
    ...overrides,
  };
}

export function action(findingId: string, overrides: Partial<Action> = {}): Action {
  return {
    id: "act-1",
    findingId,
    actionType: "ADD_EVIDENCE_COMMENT",
    targetId: "REL-1",
    payload: { body: "Evidence-linked note", refs: ["SEC-7"] },
    approvalStatus: "PENDING",
    idempotencyKey: `idem-${findingId}-1`,
    ...overrides,
  };
}

export function audit(workspaceId: string, overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    id: "audit-1",
    workspaceId,
    actorId: "user-1",
    actionType: "PROPOSAL_CREATED",
    targetId: "REL-1",
    timestamp: T0,
    outcome: "SUCCESS",
    metadata: { note: "created" },
    ...overrides,
  };
}

export function relationship(workspaceSeed: string, overrides: Partial<Relationship> = {}): Relationship {
  return {
    id: `rel-${workspaceSeed}`,
    sourceNodeId: "OPS-8",
    targetNodeId: "REL-3",
    relationshipType: "BLOCKS",
    sourcePlatform: "jira",
    evidenceReference: "link-1",
    ...overrides,
  };
}
