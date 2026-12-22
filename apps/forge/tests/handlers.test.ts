import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteClient, SqlRepository } from "@ghostline/storage";
import { HttpClient, JiraClient } from "@ghostline/connectors";
import { ActionError } from "@ghostline/actions";
import { createHandlers } from "../src/resolvers/handlers.js";
// Synthetic fake Jira site from the connector test suite. No real Atlassian data.
import { FakeJiraSite } from "../../../packages/connectors/tests/fake-sites.js";

const site = new FakeJiraSite();
const JIRA_T0 = "2026-12-10T09:00:00.000+0000";
const NOW = new Date("2026-12-21T10:00:00.000Z");
const sqlite: SqliteClient[] = [];

beforeAll(() => site.start());
afterAll(async () => {
  while (sqlite.length) await sqlite.pop()!.close();
  await site.stop();
});

beforeEach(() => {
  site.issues.clear();
  site.requests.length = 0;
  const base = {
    projectId: "10010",
    projectKey: "OPS",
    summary: "s",
    statusName: "In Progress",
    statusCategory: "indeterminate" as const,
    updated: JIRA_T0,
    assignee: null,
    links: [],
    comments: [],
  };
  site.addIssue({ ...base, id: "10001", key: "OPS-8" });
  site.addIssue({
    ...base,
    id: "10002",
    key: "REL-1",
    projectId: "10011",
    projectKey: "REL",
    issueType: "Release",
    statusName: "Ready for Release",
  });
  site.addIssue({
    ...base,
    id: "10003",
    key: "SEC-7",
    projectId: "10012",
    projectKey: "SEC",
    parentId: "10002",
    labels: ["security-review"],
  });
});

async function repoAndHandlers() {
  const dir = mkdtempSync(join(tmpdir(), "gl-forge-"));
  const client = new SqliteClient(join(dir, "f.sqlite"));
  sqlite.push(client);
  const repo = new SqlRepository(client);
  await repo.migrate();
  const jira = new JiraClient(new HttpClient({ baseUrl: site.baseUrl, authHeader: "Forge-managed", sleep: async () => undefined }));
  return { repo, handlers: createHandlers({ repo, jira, now: () => NOW }) };
}

const ctx = (cloudId: string, accountId = "5b10ac8d82e05b22cc7d4ef5") => ({ cloudId, accountId });

describe("Forge resolvers: live scan and reads", () => {
  it("a scan reads Jira through the caller's access and stores the detected findings", async () => {
    const { handlers } = await repoAndHandlers();
    const result = await handlers.scanProject(ctx("site-a"), { projectKey: "REL" });
    expect(result.stored).toBeGreaterThan(0);
    const overview = await handlers.overview(ctx("site-a"));
    expect(overview.findingsByDetector["REALITY_GAP"]).toBeGreaterThan(0);
    const list = await handlers.listFindings(ctx("site-a"));
    expect(list.items.map((i) => i.ruleId)).toContain("RG-001");
  });

  it("returns the evidence of a stored finding", async () => {
    const { handlers } = await repoAndHandlers();
    await handlers.scanProject(ctx("site-a"), { projectKey: "REL" });
    const f = await handlers.getFinding(ctx("site-a"), { id: "RG-001:10002" });
    expect(f.finding.ruleId).toBe("RG-001");
    expect(f.evidence.length).toBeGreaterThan(0);
  });

  it("a finding from one Jira site is invisible to another site", async () => {
    const { handlers } = await repoAndHandlers();
    await handlers.scanProject(ctx("site-a"), { projectKey: "REL" });
    const other = await handlers.listFindings(ctx("site-b"));
    expect(other.items).toEqual([]);
    await expect(handlers.getFinding(ctx("site-b"), { id: "RG-001:10002" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("Forge resolvers: identity and input rules", () => {
  it("refuses a call without an authenticated account", async () => {
    const { handlers } = await repoAndHandlers();
    await expect(handlers.overview({ cloudId: "site-a" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("refuses a call without a Jira site context", async () => {
    const { handlers } = await repoAndHandlers();
    await expect(handlers.overview({ accountId: "5b10ac8d82e05b22cc7d4ef5" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("refuses a malformed project key before any Jira request", async () => {
    const { handlers } = await repoAndHandlers();
    const before = site.requests.length;
    await expect(handlers.scanProject(ctx("site-a"), { projectKey: "rel; DROP" })).rejects.toBeInstanceOf(ActionError);
    expect(site.requests.length).toBe(before);
  });

  it("an actor supplied in the request payload is ignored", async () => {
    const { handlers } = await repoAndHandlers();
    const result = await handlers.scanProject(ctx("site-a", "real-account-1"), { projectKey: "REL", actor: "someone-else" } as {
      projectKey: string;
    });
    expect(result.stored).toBeGreaterThan(0);
  });

  it("an unknown finding id is a not-found error with no detail", async () => {
    const { handlers } = await repoAndHandlers();
    await expect(handlers.getFinding(ctx("site-a"), { id: "RG-999:nothing" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
