import { ConnectorError, malformed } from "./errors.js";
import { type HttpClient } from "./http-client.js";
import { adfToText, textToAdf } from "./adf.js";

const MAX_PAGES = 1000;
export const JIRA_ISSUE_FIELDS = [
  "summary",
  "status",
  "priority",
  "issuetype",
  "project",
  "labels",
  "parent",
  "assignee",
  "updated",
  "issuelinks",
] as const;

export interface JiraProject {
  id: string;
  key: string;
  name: string;
}

export interface JiraIssueLink {
  id: string;
  typeName: string;
  /** OUTWARD: this issue is the source of the relation (e.g. "blocks"). INWARD: this issue is the target ("is blocked by"). */
  direction: "OUTWARD" | "INWARD";
  otherIssueId: string;
  otherIssueKey: string;
}

export interface JiraIssue {
  id: string;
  key: string;
  projectId: string;
  projectKey: string;
  summary: string;
  status: string;
  statusCategory: "TODO" | "IN_PROGRESS" | "DONE";
  priority: "LOWEST" | "LOW" | "MEDIUM" | "HIGH" | "HIGHEST" | "UNKNOWN";
  issueType: string;
  labels: string[];
  parentId?: string;
  /**
   * undefined = the field was not returned (unknown). null = returned and unassigned. string = assigned.
   * Never treat undefined as unassigned.
   */
  assigneeId?: string | null;
  /** undefined = links were not returned. Link creation refuses to proceed without a verified link list. */
  links?: JiraIssueLink[];
  updatedAt: Date;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
function str(v: unknown, where: string): string {
  if (typeof v !== "string") throw malformed(where);
  return v;
}
/** Jira timestamps look like 2026-12-10T09:00:00.000+0000. Normalize the offset so Date.parse accepts it. */
export function parseJiraDate(raw: string): Date {
  const normalized = raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) throw malformed("timestamp");
  return d;
}

function categoryOf(v: unknown): JiraIssue["statusCategory"] {
  const key = isObj(v) ? v["key"] : undefined;
  if (key === "new") return "TODO";
  if (key === "indeterminate") return "IN_PROGRESS";
  if (key === "done") return "DONE";
  throw malformed("statusCategory");
}

function priorityOf(name: unknown): JiraIssue["priority"] {
  switch (name) {
    case "Highest":
      return "HIGHEST";
    case "High":
      return "HIGH";
    case "Medium":
      return "MEDIUM";
    case "Low":
      return "LOW";
    case "Lowest":
      return "LOWEST";
    default:
      return "UNKNOWN";
  }
}

function mapLink(raw: unknown): JiraIssueLink {
  if (!isObj(raw)) throw malformed("issuelink");
  const type = isObj(raw["type"]) ? raw["type"] : undefined;
  const typeName = str(type?.["name"], "issuelink.type.name");
  const id = str(raw["id"], "issuelink.id");
  if (isObj(raw["outwardIssue"])) {
    return {
      id,
      typeName,
      direction: "OUTWARD",
      otherIssueId: str(raw["outwardIssue"]["id"], "outwardIssue.id"),
      otherIssueKey: str(raw["outwardIssue"]["key"], "outwardIssue.key"),
    };
  }
  if (isObj(raw["inwardIssue"])) {
    return {
      id,
      typeName,
      direction: "INWARD",
      otherIssueId: str(raw["inwardIssue"]["id"], "inwardIssue.id"),
      otherIssueKey: str(raw["inwardIssue"]["key"], "inwardIssue.key"),
    };
  }
  throw malformed("issuelink endpoints");
}

/** Maps a Jira issue JSON object. Missing fields become undefined rather than defaults where absence matters. */
export function mapIssue(raw: unknown): JiraIssue {
  if (!isObj(raw)) throw malformed("issue");
  const f = raw["fields"];
  if (!isObj(f)) throw malformed("issue.fields");
  const project = f["project"];
  if (!isObj(project)) throw malformed("project");
  const status = f["status"];
  if (!isObj(status)) throw malformed("status");

  let assigneeId: string | null | undefined;
  if ("assignee" in f) {
    if (f["assignee"] === null) assigneeId = null;
    else if (isObj(f["assignee"])) assigneeId = str(f["assignee"]["accountId"], "assignee.accountId");
    else throw malformed("assignee");
  }
  const parent = isObj(f["parent"]) ? str(f["parent"]["id"], "parent.id") : undefined;
  const issueType = isObj(f["issuetype"]) ? str(f["issuetype"]["name"], "issuetype.name") : "Unknown";

  return {
    id: str(raw["id"], "issue.id"),
    key: str(raw["key"], "issue.key"),
    projectId: str(project["id"], "project.id"),
    projectKey: str(project["key"], "project.key"),
    summary: str(f["summary"], "summary"),
    status: str(status["name"], "status.name"),
    statusCategory: categoryOf(status["statusCategory"]),
    priority: priorityOf(isObj(f["priority"]) ? f["priority"]["name"] : undefined),
    issueType,
    labels: Array.isArray(f["labels"]) ? f["labels"].filter((l): l is string => typeof l === "string") : [],
    ...(parent !== undefined ? { parentId: parent } : {}),
    ...(assigneeId !== undefined ? { assigneeId } : {}),
    ...(Array.isArray(f["issuelinks"]) ? { links: f["issuelinks"].map(mapLink) } : {}),
    updatedAt: parseJiraDate(str(f["updated"], "updated")),
  };
}

/**
 * Jira Cloud REST API v3 client. Only the endpoints GHOSTLINE needs. Permission-denied and missing
 * records both come back as null, so inaccessible content is never distinguishable from missing content.
 */
export class JiraClient {
  constructor(private readonly http: HttpClient) {}

  async listProjects(): Promise<JiraProject[]> {
    const out: JiraProject[] = [];
    let startAt = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const json = await this.http.request("GET", "/rest/api/3/project/search", {
        query: { startAt, maxResults: 50 },
        idempotent: true,
      });
      if (!isObj(json) || !Array.isArray(json["values"])) throw malformed("project search");
      for (const v of json["values"]) {
        if (!isObj(v)) throw malformed("project");
        out.push({ id: str(v["id"], "project.id"), key: str(v["key"], "project.key"), name: str(v["name"], "project.name") });
      }
      if (json["isLast"] === true || json["values"].length === 0) return out;
      startAt += json["values"].length;
    }
    throw malformed("project pagination limit");
  }

  /** Returns null when the issue does not exist or the user cannot see it. */
  async getIssue(idOrKey: string): Promise<JiraIssue | null> {
    try {
      const json = await this.http.request("GET", `/rest/api/3/issue/${encodeURIComponent(idOrKey)}`, {
        query: { fields: JIRA_ISSUE_FIELDS.join(",") },
        idempotent: true,
      });
      return mapIssue(json);
    } catch (err) {
      if (err instanceof ConnectorError && (err.kind === "FORBIDDEN" || err.kind === "NOT_FOUND")) return null;
      throw err;
    }
  }

  /** Token-paginated JQL search. Stops on isLast or a missing token, and refuses a repeating token. */
  async searchIssues(jql: string): Promise<JiraIssue[]> {
    const out: JiraIssue[] = [];
    let token: string | undefined;
    const seen = new Set<string>();
    for (let page = 0; page < MAX_PAGES; page++) {
      const json = await this.http.request("POST", "/rest/api/3/search/jql", {
        body: { jql, fields: [...JIRA_ISSUE_FIELDS], maxResults: 100, ...(token !== undefined ? { nextPageToken: token } : {}) },
        idempotent: true,
      });
      if (!isObj(json) || !Array.isArray(json["issues"])) throw malformed("search page");
      for (const i of json["issues"]) out.push(mapIssue(i));
      const next = json["nextPageToken"];
      if (json["isLast"] === true || typeof next !== "string" || next === "") return out;
      if (seen.has(next)) throw malformed("repeating page token");
      seen.add(next);
      token = next;
    }
    throw malformed("search pagination limit");
  }

  /** Comment texts (ADF flattened). Returns null when the issue is not visible. */
  async listComments(issueKey: string): Promise<{ id: string; text: string }[] | null> {
    const out: { id: string; text: string }[] = [];
    let startAt = 0;
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const json = await this.http.request("GET", `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
          query: { startAt, maxResults: 100 },
          idempotent: true,
        });
        if (!isObj(json) || !Array.isArray(json["comments"]) || typeof json["total"] !== "number") throw malformed("comment page");
        for (const c of json["comments"]) {
          if (!isObj(c)) throw malformed("comment");
          out.push({ id: str(c["id"], "comment.id"), text: adfToText(c["body"]) });
        }
        startAt += json["comments"].length;
        if (json["comments"].length === 0 || startAt >= (json["total"] as number)) return out;
      }
      throw malformed("comment pagination limit");
    } catch (err) {
      if (err instanceof ConnectorError && (err.kind === "FORBIDDEN" || err.kind === "NOT_FOUND")) return null;
      throw err;
    }
  }

  /** Creates a comment. Not retried. Returns the new comment id. */
  async createComment(issueKey: string, text: string): Promise<string> {
    const json = await this.http.request("POST", `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
      body: { body: textToAdf(text) },
      idempotent: false,
    });
    if (!isObj(json)) throw malformed("created comment");
    return str(json["id"], "created comment id");
  }

  /**
   * Creates a Blocks link: `blockerKey` blocks `blockedKey`. In the Jira issueLink API the blocking side
   * is the outward issue of the "Blocks" link type. Not retried.
   */
  async createIssueLink(blockerKey: string, blockedKey: string): Promise<void> {
    await this.http.request("POST", "/rest/api/3/issueLink", {
      body: { type: { name: "Blocks" }, outwardIssue: { key: blockerKey }, inwardIssue: { key: blockedKey } },
      idempotent: false,
    });
  }
}
