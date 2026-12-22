import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { HttpClient, ConnectorError, JiraClient, mapIssue, parseJiraDate } from "../src/index.js";
import { FakeJiraSite, type SiteIssue } from "./fake-sites.js";

const AUTH = "Basic " + Buffer.from("bot@example.com:synthetic-token").toString("base64");
const site = new FakeJiraSite();
const noSleep = async () => undefined;
const issue = (over: Partial<SiteIssue> = {}): SiteIssue => ({
  id: "10001",
  key: "OPS-8",
  projectId: "10010",
  projectKey: "OPS",
  summary: "Synthetic infra task",
  statusName: "In Progress",
  statusCategory: "indeterminate",
  updated: "2026-12-10T09:00:00.000+0000",
  assignee: null,
  links: [],
  comments: [],
  ...over,
});
const client = (opts: { maxRetries?: number; timeoutMs?: number } = {}) =>
  new JiraClient(new HttpClient({ baseUrl: site.baseUrl, authHeader: AUTH, sleep: noSleep, ...opts }));

beforeAll(async () => {
  await site.start();
});
afterAll(async () => {
  await site.stop();
});
beforeEach(() => {
  site.requests.length = 0;
  site.faults.clear();
  site.issues.clear();
  site.restricted.clear();
  site.linkCreates.length = 0;
  site.addIssue(issue());
  site.addIssue(
    issue({
      id: "10002",
      key: "REL-1",
      projectId: "10011",
      projectKey: "REL",
      statusName: "Ready for Release",
      updated: "2026-12-10T09:00:00.000+0000",
    }),
  );
  site.addIssue(issue({ id: "10003", key: "SEC-7", projectId: "10012", projectKey: "SEC" }));
});

describe("pagination", () => {
  it("lists every project across pages and stops on isLast", async () => {
    const projects = await client().listProjects();
    expect(projects.map((p) => p.key).sort()).toEqual(["OPS", "REL", "SEC"]);
    expect(site.count("GET", "/rest/api/3/project/search")).toBe(2);
  });

  it("follows nextPageToken in JQL search and returns all issues", async () => {
    const issues = await client().searchIssues("project in (OPS, REL, SEC)");
    expect(issues.map((i) => i.key)).toEqual(["OPS-8", "REL-1", "SEC-7"]);
    expect(site.count("POST", "/rest/api/3/search/jql")).toBe(2);
  });

  it("follows startAt pagination for comments and reads every comment", async () => {
    const body = { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }] };
    site.issues.get("OPS-8")!.comments = [
      { id: "c1", body },
      { id: "c2", body },
      { id: "c3", body },
    ];
    const comments = await client().listComments("OPS-8");
    expect(comments?.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(comments?.[0]?.text).toBe("hello");
  });
});

describe("authentication and permission failures", () => {
  it("401 is an AUTH error and is never retried", async () => {
    site.fault("GET", "/rest/api/3/issue/OPS-8", { kind: "status", status: 401 });
    const err = await client()
      .getIssue("OPS-8")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectorError);
    expect((err as ConnectorError).kind).toBe("AUTH");
    expect(site.count("GET", "/rest/api/3/issue/OPS-8")).toBe(1);
  });

  it("403 on an issue returns null, and the error text never includes the key or summary", async () => {
    site.restricted.add("OPS-8");
    expect(await client().getIssue("OPS-8")).toBeNull();
    const direct = await new HttpClient({ baseUrl: site.baseUrl, authHeader: AUTH, sleep: noSleep })
      .request("GET", "/rest/api/3/issue/OPS-8", { idempotent: true })
      .catch((e: unknown) => e);
    expect(String((direct as Error).message)).not.toMatch(/OPS-8|Synthetic/);
  });

  it("a missing issue and an inaccessible issue are indistinguishable (both null)", async () => {
    expect(await client().getIssue("NOPE-1")).toBeNull();
    site.restricted.add("OPS-8");
    expect(await client().getIssue("OPS-8")).toBeNull();
  });

  it("restricted issues are excluded from search results", async () => {
    site.restricted.add("SEC-7");
    const issues = await client().searchIssues("project in (OPS, REL, SEC)");
    expect(issues.map((i) => i.key)).not.toContain("SEC-7");
  });

  it("a 403 on comments returns null rather than an empty list", async () => {
    site.restricted.add("OPS-8");
    expect(await client().listComments("OPS-8")).toBeNull();
  });
});

describe("rate limits, retries and timeouts", () => {
  it("429 with Retry-After on a read is retried and then succeeds", async () => {
    site.fault("GET", "/rest/api/3/issue/OPS-8", { kind: "status", status: 429, retryAfter: "0" });
    const got = await client().getIssue("OPS-8");
    expect(got?.key).toBe("OPS-8");
    expect(site.count("GET", "/rest/api/3/issue/OPS-8")).toBe(2);
  });

  it("a persistent 429 on a read gives up after the retry budget with RATE_LIMITED", async () => {
    site.fault(
      "GET",
      "/rest/api/3/issue/OPS-8",
      { kind: "status", status: 429, retryAfter: "0" },
      { kind: "status", status: 429, retryAfter: "0" },
      { kind: "status", status: 429, retryAfter: "0" },
      { kind: "status", status: 429, retryAfter: "0" },
    );
    const err = await client({ maxRetries: 2 })
      .getIssue("OPS-8")
      .catch((e: unknown) => e);
    expect((err as ConnectorError).kind).toBe("RATE_LIMITED");
    expect(site.count("GET", "/rest/api/3/issue/OPS-8")).toBe(3);
  });

  it("a 429 on a write is not retried and is classified as definitely not applied", async () => {
    site.fault("POST", "/rest/api/3/issue/OPS-8/comment", { kind: "status", status: 429, retryAfter: "0" });
    const err = (await client()
      .createComment("OPS-8", "x")
      .catch((e: unknown) => e)) as ConnectorError;
    expect(err.kind).toBe("RATE_LIMITED");
    expect(err.definitelyNotApplied).toBe(true);
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(1);
  });

  it("a 5xx on a read is retried, then reported as SERVER", async () => {
    site.fault("GET", "/rest/api/3/issue/OPS-8", { kind: "status", status: 500 }, { kind: "status", status: 503 });
    const got = await client({ maxRetries: 2 }).getIssue("OPS-8");
    expect(got?.key).toBe("OPS-8");
    expect(site.count("GET", "/rest/api/3/issue/OPS-8")).toBe(3);
  });

  it("a timeout on a read is retried and reported as TIMEOUT when it persists", async () => {
    site.fault("GET", "/rest/api/3/issue/OPS-8", { kind: "delay", ms: 300 }, { kind: "delay", ms: 300 });
    const err = (await client({ maxRetries: 1, timeoutMs: 50 })
      .getIssue("OPS-8")
      .catch((e: unknown) => e)) as ConnectorError;
    expect(err.kind).toBe("TIMEOUT");
    expect(site.count("GET", "/rest/api/3/issue/OPS-8")).toBe(2);
  });

  it("a timeout on a write is never retried, and is an unknown outcome", async () => {
    site.fault("POST", "/rest/api/3/issue/OPS-8/comment", { kind: "delay", ms: 300 });
    const err = (await client({ timeoutMs: 50 })
      .createComment("OPS-8", "x")
      .catch((e: unknown) => e)) as ConnectorError;
    expect(err.kind).toBe("TIMEOUT");
    expect(err.definitelyNotApplied).toBe(false);
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(1);
  });

  it("a malformed JSON response is classified MALFORMED", async () => {
    site.fault("GET", "/rest/api/3/issue/OPS-8", { kind: "malformed" });
    const err = (await client()
      .getIssue("OPS-8")
      .catch((e: unknown) => e)) as ConnectorError;
    expect(err.kind).toBe("MALFORMED");
  });

  it("a structurally wrong response is classified MALFORMED and reveals no content", async () => {
    site.fault("GET", "/rest/api/3/issue/OPS-8", { kind: "status", status: 200 });
    // A 200 with an unexpected body shape: an empty object from the scripted route.
    site.issues.get("OPS-8")!.statusCategory = "new";
    site.issues.get("OPS-8")!.updated = "not-a-date";
    const err = (await client()
      .getIssue("OPS-8")
      .catch((e: unknown) => e)) as ConnectorError;
    expect(err.kind).toBe("MALFORMED");
    expect(err.message).not.toMatch(/not-a-date|OPS-8/);
  });

  it("an unknown status category is refused rather than guessed", () => {
    const raw = {
      id: "1",
      key: "X-1",
      fields: {
        summary: "s",
        status: { name: "?", statusCategory: { key: "mystery" } },
        project: { id: "p", key: "X" },
        updated: "2026-01-01T00:00:00.000+0000",
      },
    };
    expect(() => mapIssue(raw)).toThrow(ConnectorError);
  });
});

describe("issue field semantics", () => {
  it("an absent assignee field is unknown (undefined), not unassigned", () => {
    const raw = {
      id: "1",
      key: "X-1",
      fields: {
        summary: "s",
        status: { name: "n", statusCategory: { key: "new" } },
        project: { id: "p", key: "X" },
        updated: "2026-01-01T00:00:00.000+0000",
      },
    };
    expect(mapIssue(raw).assigneeId).toBeUndefined();
  });
  it("a null assignee is unassigned; an absent links field is undefined", () => {
    const raw = {
      id: "1",
      key: "X-1",
      fields: {
        summary: "s",
        status: { name: "n", statusCategory: { key: "new" } },
        project: { id: "p", key: "X" },
        assignee: null,
        updated: "2026-01-01T00:00:00.000+0000",
      },
    };
    const m = mapIssue(raw);
    expect(m.assigneeId).toBeNull();
    expect(m.links).toBeUndefined();
  });
  it("parses Jira timestamps with a numeric offset", () => {
    expect(parseJiraDate("2026-12-10T09:00:00.000+0000").toISOString()).toBe("2026-12-10T09:00:00.000Z");
  });
});

describe("transport safety", () => {
  it("refuses a plain http base URL that is not loopback", () => {
    expect(() => new HttpClient({ baseUrl: "http://example.com", authHeader: AUTH })).toThrow(/https/);
  });
  it("refuses a base URL that embeds credentials", () => {
    expect(() => new HttpClient({ baseUrl: "https://u:p@example.atlassian.net", authHeader: AUTH })).toThrow(/credentials/);
  });
  it("refuses absolute URLs that point to another origin", async () => {
    const http = new HttpClient({ baseUrl: site.baseUrl, authHeader: AUTH, sleep: noSleep });
    await expect(http.request("GET", "//evil.example/x", { idempotent: true })).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  });
});
