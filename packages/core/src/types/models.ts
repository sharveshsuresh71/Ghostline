import { z } from "zod";

export const Platform = z.enum(["jira", "confluence", "github", "gitlab", "local"]);
export type Platform = z.infer<typeof Platform>;

export const FindingStatus = z.enum(["OPEN", "INVESTIGATING", "NEEDS_RECHECK", "CONFIRMED", "DISMISSED", "RESOLVED"]);
export type FindingStatus = z.infer<typeof FindingStatus>;

export const DetectorType = z.enum(["REALITY_GAP", "HIDDEN_DEPENDENCY", "KNOWLEDGE_ISLAND", "SILENT_RISK"]);
export type DetectorType = z.infer<typeof DetectorType>;

export const Severity = z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);
export type Severity = z.infer<typeof Severity>;

export const EvidenceSourceType = z.enum(["JIRA_ISSUE", "JIRA_LINK", "JIRA_COMMENT", "CONFLUENCE_PAGE", "LOCAL"]);
export type EvidenceSourceType = z.infer<typeof EvidenceSourceType>;

export const RelationshipType = z.enum(["BLOCKS", "DEPENDS_ON", "REFERENCES", "BELONGS_TO", "DOCUMENTS", "RELATED_TO"]);
export type RelationshipType = z.infer<typeof RelationshipType>;

const id = z.string().min(1).max(256);
const isoDate = z.coerce.date();

export const WorkspaceSchema = z
  .object({
    id,
    name: z.string().min(1).max(200),
    platform: Platform,
    installationId: z.string().min(1).max(256),
    createdAt: isoDate,
  })
  .strict();
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const ProjectSchema = z
  .object({
    id,
    workspaceId: id,
    key: z.string().min(1).max(32),
    name: z.string().min(1).max(200),
    sourceUrl: z.string().url().optional(),
  })
  .strict();
export type Project = z.infer<typeof ProjectSchema>;

export const IssueSchema = z
  .object({
    id,
    projectId: id,
    key: z.string().regex(/^[A-Z][A-Z0-9_]+-\d+$/),
    summary: z.string().max(1000),
    description: z.string().max(100_000).optional(),
    status: z.string().min(1).max(64),
    statusCategory: z.enum(["TODO", "IN_PROGRESS", "DONE"]),
    priority: z.enum(["LOWEST", "LOW", "MEDIUM", "HIGH", "HIGHEST", "UNKNOWN"]),
    assigneeId: id.optional(),
    updatedAt: isoDate,
    sourceUrl: z.string().url().optional(),
  })
  .strict();
export type Issue = z.infer<typeof IssueSchema>;

export const DocumentSchema = z
  .object({
    id,
    workspaceId: id,
    title: z.string().min(1).max(500),
    status: z.string().max(64).optional(),
    labels: z.array(z.string().max(128)).max(100),
    updatedAt: isoDate,
    sourceUrl: z.string().url().optional(),
  })
  .strict();
export type Document = z.infer<typeof DocumentSchema>;

export const PersonSchema = z
  .object({
    id,
    displayName: z.string().min(1).max(200),
    sourceAccountId: z.string().min(1).max(256),
  })
  .strict();
export type Person = z.infer<typeof PersonSchema>;

export const RelationshipSchema = z
  .object({
    id,
    sourceNodeId: id,
    targetNodeId: id,
    relationshipType: RelationshipType,
    sourcePlatform: Platform,
    evidenceReference: id,
  })
  .strict();
export type Relationship = z.infer<typeof RelationshipSchema>;

export const EvidenceLocationSchema = z
  .object({
    field: z.enum(["summary", "title", "description", "comment"]),
    /** Inclusive start and exclusive end offsets into the source field text. */
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
  })
  .strict()
  .refine((l) => l.end >= l.start, "end must not precede start");

export const EvidenceSchema = z
  .object({
    id,
    findingId: id,
    sourceType: EvidenceSourceType,
    sourceId: id,
    sourceUrl: z.string().url().optional(),
    excerpt: z.string().max(2000).optional(),
    location: EvidenceLocationSchema.optional(),
    truncated: z.boolean().optional(),
    sourceUpdatedAt: isoDate.optional(),
    capturedAt: isoDate,
  })
  .strict();
export type Evidence = z.infer<typeof EvidenceSchema>;

export const FindingSchema = z
  .object({
    id,
    workspaceId: id,
    detectorType: DetectorType,
    ruleId: z.string().regex(/^(RG|HD|KI|SR)-\d{3}$/),
    ruleVersion: z.number().int().positive(),
    severity: Severity,
    status: FindingStatus,
    summary: z.string().min(1).max(500),
    explanation: z.string().min(1).max(4000),
    confidence: z.enum(["LOW", "MEDIUM", "HIGH"]),
    createdAt: isoDate,
    updatedAt: isoDate,
    lastVerifiedAt: isoDate.optional(),
  })
  .strict();
export type Finding = z.infer<typeof FindingSchema>;

export const ActionType = z.enum(["PROPOSE_BLOCKER", "LINK_ISSUE", "ADD_EVIDENCE_COMMENT", "UPDATE_RELEASE_RISK"]);
export type ActionType = z.infer<typeof ActionType>;

/** UNKNOWN: a write may or may not have reached Jira. Requires reconciliation, never an automatic retry. */
export const ApprovalStatus = z.enum(["PENDING", "APPROVED", "REJECTED", "EXECUTING", "EXECUTED", "FAILED", "UNKNOWN"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const ActionSchema = z
  .object({
    id,
    findingId: id,
    actionType: ActionType,
    targetId: id,
    payload: z.record(z.unknown()),
    approvalStatus: ApprovalStatus,
    approvedBy: id.optional(),
    executedAt: isoDate.optional(),
    executionResult: z.string().max(2000).optional(),
    idempotencyKey: id,
  })
  .strict();
export type Action = z.infer<typeof ActionSchema>;

export const AuditEventSchema = z
  .object({
    id,
    workspaceId: id,
    actorId: id,
    actionType: z.string().min(1).max(64),
    targetId: id,
    timestamp: isoDate,
    outcome: z.enum(["SUCCESS", "FAILURE", "REJECTED", "DENIED"]),
    metadata: z.record(z.unknown()),
  })
  .strict();
export type AuditEvent = z.infer<typeof AuditEventSchema>;
