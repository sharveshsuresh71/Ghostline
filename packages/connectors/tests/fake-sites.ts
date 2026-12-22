// Deterministic fake Atlassian sites on 127.0.0.1. Test infrastructure only. Contains no real data.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type Fault = { kind: "status"; status: number; retryAfter?: string } | { kind: "delay"; ms: number } | { kind: "malformed" };

export interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

interface Reply {
  status: number;
  json?: unknown;
  raw?: string;
  headers?: Record<string, string>;
}

/** Small server base: records every request and applies scripted faults keyed by "METHOD /path". */
export class FakeSite {
  readonly requests: Req[] = [];
  readonly faults = new Map<string, Fault[]>();
  private server?: Server;
  baseUrl = "";
  private readonly pending = new Set<NodeJS.Timeout>();

  fault(method: string, path: string, ...faults: Fault[]): void {
    const key = `${method} ${path}`;
    this.faults.set(key, [...(this.faults.get(key) ?? []), ...faults]);
  }

  count(method: string, path: string): number {
    return this.requests.filter((r) => r.method === method && r.path === path).length;
  }

  protected route(_req: Req): Reply {
    return { status: 404, json: { errorMessages: ["not configured"] } };
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", () => resolve()));
    const { port } = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    for (const t of this.pending) clearTimeout(t);
    this.pending.clear();
    if (!this.server) return;
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    let raw = "";
    for await (const chunk of req) raw += chunk as string;
    let body: unknown = undefined;
    if (raw !== "") {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const method = req.method ?? "GET";
    const entry: Req = { method, path: url.pathname, query: url.searchParams, body };
    this.requests.push(entry);

    const scripted = this.faults.get(`${method} ${url.pathname}`)?.shift();
    if (scripted?.kind === "status") {
      res.writeHead(scripted.status, {
        "content-type": "application/json",
        ...(scripted.retryAfter !== undefined ? { "retry-after": scripted.retryAfter } : {}),
      });
      res.end(JSON.stringify({ errorMessages: ["scripted failure"] }));
      return;
    }
    if (scripted?.kind === "malformed") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{not json");
      return;
    }

    // The route runs first, so a delayed response may still carry a mutation that was applied.
    const reply = this.route(entry);
    const send = (): void => {
      if (res.writableEnded) return;
      res.writeHead(reply.status, { "content-type": "application/json", ...(reply.headers ?? {}) });
      res.end(reply.raw ?? (reply.json === undefined ? "" : JSON.stringify(reply.json)));
    };
    if (scripted?.kind === "delay") {
      const t = setTimeout(() => {
        this.pending.delete(t);
        send();
      }, scripted.ms);
      this.pending.add(t);
      return;
    }
    send();
  }
}

export interface SiteIssue {
  id: string;
  key: string;
  projectId: string;
  projectKey: string;
  summary: string;
  statusName: string;
  statusCategory: "new" | "indeterminate" | "done";
  /** Jira-format timestamp. */
  updated: string;
  /** undefined = omit the assignee key entirely. null = unassigned. */
  assignee?: null | string;
  issueType?: string;
  labels?: string[];
  parentId?: string;
  links: unknown[];
  comments: { id: string; body: unknown }[];
}

/** Fake Jira Cloud REST v3. Pages are two items long, so pagination is always exercised. */
export class FakeJiraSite extends FakeSite {
  readonly issues = new Map<string, SiteIssue>();
  readonly restricted = new Set<string>();
  readonly linkCreates: { outward: string; inward: string }[] = [];
  private seq = 1000;
  pageSize = 2;

  addIssue(issue: SiteIssue): void {
    this.issues.set(issue.key, issue);
  }

  private byId(id: string): SiteIssue | undefined {
    return [...this.issues.values()].find((i) => i.id === id);
  }

  private toJson(issue: SiteIssue): unknown {
    const fields: Record<string, unknown> = {
      summary: issue.summary,
      status: { name: issue.statusName, statusCategory: { key: issue.statusCategory } },
      priority: { name: "High" },
      issuetype: { name: issue.issueType ?? "Task" },
      project: { id: issue.projectId, key: issue.projectKey },
      labels: issue.labels ?? [],
      ...(issue.parentId !== undefined ? { parent: { id: issue.parentId, key: this.byId(issue.parentId)?.key ?? "" } } : {}),
      updated: issue.updated,
      issuelinks: issue.links,
    };
    if (issue.assignee !== undefined) fields["assignee"] = issue.assignee === null ? null : { accountId: issue.assignee };
    return { id: issue.id, key: issue.key, fields };
  }

  protected route(req: Req): Reply {
    const { method, path } = req;
    if (method === "GET" && path === "/rest/api/3/project/search") {
      const projects = [...new Set([...this.issues.values()].map((i) => `${i.projectId}|${i.projectKey}`))].sort();
      const startAt = Number(req.query.get("startAt") ?? "0");
      const slice = projects.slice(startAt, startAt + this.pageSize);
      return {
        status: 200,
        json: {
          values: slice.map((p) => {
            const [id, key] = p.split("|");
            return { id, key, name: `Project ${key}` };
          }),
          startAt,
          maxResults: this.pageSize,
          total: projects.length,
          isLast: startAt + this.pageSize >= projects.length,
        },
      };
    }
    if (method === "POST" && path === "/rest/api/3/search/jql") {
      const jql = String((req.body as { jql?: unknown })?.jql ?? "");
      const parentMatch = /parent in \(([^)]*)\)/.exec(jql);
      const parentKeys = parentMatch ? parentMatch[1]!.split(",").map((k) => k.trim()) : undefined;
      const all = [...this.issues.values()]
        .filter((i) => !this.restricted.has(i.key))
        .filter((i) => parentKeys === undefined || (i.parentId !== undefined && parentKeys.includes(this.byId(i.parentId)?.key ?? "")))
        .sort((a, b) => a.key.localeCompare(b.key));
      const n =
        typeof (req.body as { nextPageToken?: unknown })?.nextPageToken === "string"
          ? Number(String((req.body as { nextPageToken: string }).nextPageToken).slice(1))
          : 0;
      const slice = all.slice(n * this.pageSize, (n + 1) * this.pageSize);
      const more = (n + 1) * this.pageSize < all.length;
      return {
        status: 200,
        json: { issues: slice.map((i) => this.toJson(i)), ...(more ? { nextPageToken: `p${n + 1}` } : {}), isLast: !more },
      };
    }
    const issueMatch = /^\/rest\/api\/3\/issue\/([^/]+)(\/comment)?$/.exec(path);
    if (issueMatch) {
      const key = decodeURIComponent(issueMatch[1]!);
      const isComment = issueMatch[2] === "/comment";
      const issue = this.issues.get(key) ?? this.byId(key);
      if (!issue) return { status: 404, json: { errorMessages: ["Issue does not exist"] } };
      if (this.restricted.has(issue.key)) return { status: 403, json: { errorMessages: ["forbidden"] } };
      if (!isComment) {
        if (method !== "GET") return { status: 405, json: {} };
        return { status: 200, json: this.toJson(issue) };
      }
      if (method === "POST") {
        const id = String(++this.seq);
        issue.comments.push({ id, body: (req.body as { body: unknown }).body });
        return { status: 201, json: { id } };
      }
      const startAt = Number(req.query.get("startAt") ?? "0");
      const slice = issue.comments.slice(startAt, startAt + this.pageSize);
      return {
        status: 200,
        json: {
          comments: slice.map((c) => ({ id: c.id, body: c.body })),
          startAt,
          maxResults: this.pageSize,
          total: issue.comments.length,
        },
      };
    }
    if (method === "POST" && path === "/rest/api/3/issueLink") {
      const b = req.body as { type: { name: string }; outwardIssue: { key: string }; inwardIssue: { key: string } };
      const outward = this.issues.get(b.outwardIssue.key);
      const inward = this.issues.get(b.inwardIssue.key);
      if (!outward || !inward) return { status: 400, json: { errorMessages: ["bad endpoints"] } };
      this.linkCreates.push({ outward: outward.key, inward: inward.key });
      const id = String(++this.seq);
      // The blocker (outward) gets an outward entry; the blocked issue (inward) gets an inward entry.
      outward.links.push({
        id,
        type: { name: "Blocks", inward: "is blocked by", outward: "blocks" },
        outwardIssue: { id: inward.id, key: inward.key },
      });
      inward.links.push({
        id,
        type: { name: "Blocks", inward: "is blocked by", outward: "blocks" },
        inwardIssue: { id: outward.id, key: outward.key },
      });
      return { status: 201, raw: "" };
    }
    return { status: 404, json: { errorMessages: ["unknown route"] } };
  }
}

export interface SitePage {
  id: string;
  title: string;
  status: string;
  spaceId: string;
  versionNumber: number;
  versionCreatedAt: string;
  labels: string[];
  versions: { number: number; createdAt: string }[];
}

/** Fake Confluence Cloud REST v2 with cursor pagination on labels, versions and pages. */
export class FakeConfluenceSite extends FakeSite {
  readonly pages = new Map<string, SitePage>();
  readonly restrictedPages = new Set<string>();
  readonly restrictedHistory = new Set<string>();
  pageSize = 2;

  addPage(page: SitePage): void {
    this.pages.set(page.id, page);
  }

  private next(path: string, query: Record<string, string>, offset: number, total: number): unknown {
    if (offset + this.pageSize >= total) return {};
    const q = new URLSearchParams({ ...query, cursor: `c${offset + this.pageSize}` });
    return { next: `${path}?${q.toString()}` };
  }

  private slice<T>(items: T[], req: Req): { items: T[]; offset: number } {
    const cursor = req.query.get("cursor");
    const offset = cursor ? Number(cursor.slice(1)) : 0;
    return { items: items.slice(offset, offset + this.pageSize), offset };
  }

  protected route(req: Req): Reply {
    const { method, path } = req;
    if (method !== "GET") return { status: 405, json: {} };
    const page = /^\/wiki\/api\/v2\/pages\/([^/]+)(\/labels|\/versions)?$/.exec(path);
    if (page) {
      const id = page[1]!;
      const sub = page[2];
      const p = this.pages.get(id);
      if (!p || this.restrictedPages.has(id)) return { status: p ? 403 : 404, json: { errors: [{ status: p ? 403 : 404 }] } };
      if (sub === "/labels") {
        const { items, offset } = this.slice(
          p.labels.map((name, i) => ({ id: `l${i}`, name })),
          req,
        );
        return { status: 200, json: { results: items, _links: this.next(path, {}, offset, p.labels.length) } };
      }
      if (sub === "/versions") {
        if (this.restrictedHistory.has(id)) return { status: 403, json: {} };
        const { items, offset } = this.slice(p.versions, req);
        return { status: 200, json: { results: items, _links: this.next(path, {}, offset, p.versions.length) } };
      }
      return {
        status: 200,
        json: {
          id: p.id,
          title: p.title,
          status: p.status,
          spaceId: p.spaceId,
          version: { number: p.versionNumber, createdAt: p.versionCreatedAt },
          _links: { webui: `/spaces/${p.spaceId}/pages/${p.id}` },
        },
      };
    }
    if (path === "/wiki/api/v2/pages") {
      const spaceId = req.query.get("space-id") ?? "";
      const all = [...this.pages.values()].filter((p) => p.spaceId === spaceId && !this.restrictedPages.has(p.id));
      const { items, offset } = this.slice(all, req);
      const query = { "space-id": spaceId, limit: "100" };
      return {
        status: 200,
        json: {
          results: items.map((p) => ({
            id: p.id,
            title: p.title,
            status: p.status,
            spaceId: p.spaceId,
            version: { number: p.versionNumber, createdAt: p.versionCreatedAt },
          })),
          _links: this.next("/wiki/api/v2/pages", query, offset, all.length),
        },
      };
    }
    return { status: 404, json: {} };
  }
}
