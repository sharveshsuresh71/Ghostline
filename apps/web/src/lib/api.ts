import { z } from "zod";
import { accessToken, authMode } from "./auth";

/** Empty in local dev (Vite proxy / same origin). Set VITE_API_BASE_URL to the API host when the UI is hosted elsewhere. */
const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Development identity selected in the UI. Sent as a header; the API refuses unknown users. */
export const DEV_USERS = [
  { id: "demo-alice", label: "Alice · proposer" },
  { id: "demo-bob", label: "Bob · approver" },
  { id: "demo-dave", label: "Dave · executor" },
  { id: "demo-carol", label: "Carol · viewer" },
  { id: "demo-pat", label: "Pat · proposer + approver" },
] as const;

export function currentUser(): string {
  return localStorage.getItem("ghostline.user") ?? "demo-alice";
}

/** Fetches and validates a JSON response. Shape mismatches fail loudly instead of rendering partial data. */
/** Headers for every API call. Bearer token in oidc mode; the demo header only in dev mode. */
const WORKSPACE_KEY = "ghostline.workspace";
export function selectedWorkspace(): string {
  return sessionStorage.getItem(WORKSPACE_KEY) ?? "ws-demo";
}
export function setSelectedWorkspace(id: string): void {
  sessionStorage.setItem(WORKSPACE_KEY, id);
}

export const WorkspacesSchema = z.object({
  items: z.array(z.object({ workspaceId: z.string(), role: z.string() })),
  total: z.number(),
});

export function requestHeaders(workspaceId = selectedWorkspace()): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json", "x-ghostline-workspace": workspaceId };
  if (authMode() === "oidc") {
    const token = accessToken();
    if (token) headers["authorization"] = `Bearer ${token}`;
  } else {
    headers["x-ghostline-user"] = currentUser();
  }
  return headers;
}

export async function apiGet<T extends z.ZodTypeAny>(path: string, schema: T): Promise<z.infer<T>> {
  const res = await fetch(`${API_BASE}${path}`, { headers: requestHeaders() });
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = z.object({ error: z.string().optional(), message: z.string().optional() }).safeParse(body);
    throw new ApiError(
      res.status,
      err.success ? (err.data.error ?? "HTTP_ERROR") : "HTTP_ERROR",
      err.success ? (err.data.message ?? `Request failed (${res.status})`) : `Request failed (${res.status})`,
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(res.status, "INVALID_RESPONSE", `Response from ${path} did not match the expected shape`);
  return parsed.data;
}

export const OverviewSchema = z.object({
  dataset: z.string(),
  projects: z.number(),
  issues: z.number(),
  openIssues: z.number(),
  dependencyLinks: z.number(),
  findingsTotal: z.number(),
  findingsBySeverity: z.record(z.number()),
  findingsByDetector: z.record(z.number()),
  findingsByStatus: z.record(z.number()),
  crossProjectChains: z.number(),
  actionsByStatus: z.record(z.number()),
  auditEvents: z.number(),
  topFindings: z.array(
    z.object({
      id: z.string(),
      ruleId: z.string(),
      severity: z.string(),
      summary: z.string(),
      status: z.string(),
    }),
  ),
});
export type Overview = z.infer<typeof OverviewSchema>;

export const SessionSchema = z.object({
  user: z.string(),
  workspace: z.object({ id: z.string(), name: z.string() }),
  dataset: z.string(),
  env: z.string(),
  roles: z.array(z.string()),
});
export type Session = z.infer<typeof SessionSchema>;

export const FindingSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  detectorType: z.string(),
  ruleId: z.string(),
  ruleVersion: z.number(),
  severity: z.string(),
  status: z.string(),
  summary: z.string(),
  explanation: z.string(),
  confidence: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastVerifiedAt: z.string().optional(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const FindingListSchema = z.object({ items: z.array(FindingSchema), total: z.number() });

export const EvidenceSchema = z.object({
  id: z.string(),
  findingId: z.string(),
  sourceType: z.string(),
  sourceId: z.string(),
  sourceUrl: z.string().optional(),
  excerpt: z.string().optional(),
  location: z.object({ field: z.string(), start: z.number(), end: z.number() }).optional(),
  truncated: z.boolean().optional(),
  sourceUpdatedAt: z.string().optional(),
  capturedAt: z.string(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const ActionSchema = z.object({
  id: z.string(),
  findingId: z.string(),
  actionType: z.string(),
  targetId: z.string(),
  payload: z.record(z.unknown()),
  approvalStatus: z.string(),
  approvedBy: z.string().optional(),
  executedAt: z.string().optional(),
  executionResult: z.string().optional(),
  idempotencyKey: z.string(),
});
export type Action = z.infer<typeof ActionSchema>;

export const FindingDetailSchema = z.object({
  finding: FindingSchema,
  evidence: z.array(EvidenceSchema),
  cited: z.array(
    z.object({
      id: z.string(),
      key: z.string().nullable().optional(),
      status: z.string().optional(),
      statusCategory: z.string().optional(),
      projectKey: z.string().nullable().optional(),
    }),
  ),
  actions: z.array(ActionSchema),
  rule: z.object({ id: z.string(), version: z.number() }),
});
export type FindingDetail = z.infer<typeof FindingDetailSchema>;

export const DETECTOR_LABEL: Record<string, string> = {
  REALITY_GAP: "Reality Gap",
  HIDDEN_DEPENDENCY: "Hidden Dependency",
  KNOWLEDGE_ISLAND: "Knowledge Island",
  SILENT_RISK: "Silent Risk",
};
export const STATUS_OPTIONS = ["OPEN", "INVESTIGATING", "NEEDS_RECHECK", "CONFIRMED", "DISMISSED", "RESOLVED"] as const;
export const SEVERITY_OPTIONS = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;

export const GraphSchema = z.object({
  dataset: z.string(),
  focus: z.string().optional(),
  nodes: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      label: z.string(),
      summary: z.string(),
      status: z.string(),
      statusCategory: z.string(),
      projectKey: z.string().nullable(),
      priority: z.string(),
      isRelease: z.boolean(),
      findingIds: z.array(z.string()),
    }),
  ),
  edges: z.array(
    z.object({
      id: z.string(),
      source: z.string(),
      target: z.string(),
      type: z.string(),
    }),
  ),
});
export type GraphData = z.infer<typeof GraphSchema>;

export const ActionListSchema = z.object({ items: z.array(ActionSchema), total: z.number() });

export const AuditListSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      workspaceId: z.string(),
      actorId: z.string(),
      actionType: z.string(),
      targetId: z.string(),
      timestamp: z.string(),
      outcome: z.string(),
      metadata: z.record(z.unknown()),
    }),
  ),
  total: z.number(),
  immutable: z.boolean(),
});
export type AuditEntry = z.infer<typeof AuditListSchema>["items"][number];

export const SessionRolesSchema = SessionSchema;

/** Sends a mutating request. Errors keep the API's error code and message for display. */
export async function apiSend<T extends z.ZodTypeAny>(method: "POST" | "PUT", path: string, body: unknown, schema: T): Promise<z.infer<T>> {
  // Only declare a JSON body when there is one. An empty body with a JSON content type is rejected by the API.
  const headers: Record<string, string> = requestHeaders();
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = z.object({ error: z.string().optional(), message: z.string().optional() }).safeParse(json);
    throw new ApiError(
      res.status,
      err.success ? (err.data.error ?? "HTTP_ERROR") : "HTTP_ERROR",
      err.success ? (err.data.message ?? `Request failed (${res.status})`) : `Request failed (${res.status})`,
    );
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ApiError(res.status, "INVALID_RESPONSE", `Response from ${path} did not match the expected shape`);
  return parsed.data;
}

export const SettingsSchema = z.object({
  dataset: z.string(),
  detection: z.object({
    staleAfterMs: z.number(),
    releaseIssueType: z.string(),
    readyReleaseStatuses: z.array(z.string()),
    requiredReviewLabel: z.string(),
    optionalChildLabel: z.string(),
    requiredDocLabel: z.string(),
    approvedDocStatuses: z.array(z.string()),
    maxChainDepth: z.number(),
    criticalComponents: z.array(z.string()),
    criticalPriorities: z.array(z.string()),
    criticalLabel: z.string(),
    activityWindowMs: z.number(),
    minContributionEvents: z.number(),
    concentrationThreshold: z.number(),
    minDocumentEvents: z.number(),
    minDocumentContributors: z.number(),
    trackedRiskLabels: z.array(z.string()),
    trackedRiskIssueType: z.string(),
    followUpLabel: z.string(),
  }),
  integrations: z.object({
    jira: z.object({ mode: z.string(), configured: z.boolean(), note: z.string() }),
    confluence: z.object({ mode: z.string(), configured: z.boolean(), approvalLabel: z.string().nullable(), note: z.string() }),
  }),
});
export type Settings = z.infer<typeof SettingsSchema>;
