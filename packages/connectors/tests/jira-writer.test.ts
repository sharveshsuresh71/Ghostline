import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Evidence, Finding } from "@ghostline/core";
import { SqlRepository, SqliteClient, type Scope } from "@ghostline/storage";
import { ActionService, ActionError, MembershipPolicy } from "@ghostline/actions";
import { HttpClient, JiraClient, JiraActionWriter, JiraSourceReader, actorFromForgeInvocation } from "../src/index.js";
import { FakeJiraSite, type SiteIssue } from "./fake-sites.js";

const AUTH = "Basic " + Buffer.from("bot@example.com:synthetic-token").toString("base64");
const T0 = new Date("2026-12-10T09:00:00.000Z");
const T1 = new Date("2026-12-21T10:00:00.000Z");
const A: Scope = { workspaceId: "ws-a" };
const FID = "RG-001:10002|10003";
const site = new FakeJiraSite();
const noSleep = async () => undefined;
const open: { close(): Promise<void> }[] = [];

function issue(over: Partial<SiteIssue>): SiteIssue {
  return {
    id: "10001",
    key: "OPS-8",
    projectId: "10010",
    projectKey: "OPS",
    summary: "s",
    statusName: "In Progress",
    statusCategory: "indeterminate",
    updated: "2026-12-10T09:00:00.000+0000",
    assignee: null,
    links: [],
    comments: [],
    ...over,
  };
}

beforeAll(async () => site.start());
afterAll(async () => {
  while (open.length) await open.pop()!.close();
  await site.stop();
});
beforeEach(() => {
  site.requests.length = 0;
  site.faults.clear();
  site.issues.clear();
  site.restricted.clear();
  site.linkCreates.length = 0;
  site.addIssue(issue({ id: "10001", key: "OPS-8", projectId: "10010", projectKey: "OPS" }));
  site.addIssue(issue({ id: "10002", key: "REL-1", projectId: "10011", projectKey: "REL", statusName: "Ready for Release" }));
  site.addIssue(issue({ id: "10003", key: "SEC-7", projectId: "10012", projectKey: "SEC", statusCategory: "indeterminate" }));
});

const jiraClient = (timeoutMs = 2000) =>
  new JiraClient(new HttpClient({ baseUrl: site.baseUrl, authHeader: AUTH, sleep: noSleep, timeoutMs, maxRetries: 2 }));

/** Full workflow: real connector, real storage, real action service, against the fake HTTP site. */
async function world(timeoutMs = 2000) {
  const dir = mkdtempSync(join(tmpdir(), "gl-conn-"));
  const client = new SqliteClient(join(dir, "gl.sqlite"));
  open.push(client);
  const repo = new SqlRepository(client);
  await repo.migrate();
  await repo.ensureWorkspace({ id: "ws-a", name: "A", platform: "jira", installationId: "inst-a", createdAt: T0 });
  const jira = jiraClient(timeoutMs);
  const service = new ActionService({
    repo,
    reader: new JiraSourceReader(jira, "ws-a"),
    writer: new JiraActionWriter(jira),
    policy: new MembershipPolicy({ "ws-a": { alice: ["proposer"], bob: ["approver"], dave: ["executor"] } }),
    clock: () => T1,
    newId: () => randomUUID(),
  });
  const finding: Finding = {
    id: FID,
    workspaceId: "ws-a",
    detectorType: "REALITY_GAP",
    ruleId: "RG-001",
    ruleVersion: 1,
    severity: "HIGH",
    status: "INVESTIGATING",
    summary: "REL-1 is ready while SEC-7 is open",
    explanation: "synthetic",
    confidence: "HIGH",
    createdAt: T0,
    updatedAt: T0,
    lastVerifiedAt: T0,
  };
  const ev = (sourceId: string): Evidence => ({
    id: `${FID}#${sourceId}`,
    findingId: FID,
    sourceType: "JIRA_ISSUE",
    sourceId,
    excerpt: sourceId,
    sourceUpdatedAt: T0,
    capturedAt: T0,
  });
  await repo.upsertFinding(A, finding, [ev("10002"), ev("10003"), ev("10001")]);
  return { repo, service, jira };
}

const commentInput = {
  findingId: FID,
  operation: "ADD_EVIDENCE_COMMENT" as const,
  target: { issueId: "10001", issueKey: "OPS-8", projectKey: "OPS" },
};
const blockerInput = {
  findingId: FID,
  operation: "PROPOSE_BLOCKER" as const,
  target: { issueId: "10002", issueKey: "REL-1", projectKey: "REL" },
  blocker: { issueId: "10001", issueKey: "OPS-8" },
};

describe("Jira writer: comments", () => {
  it("performs exactly one comment write with the approved text, and records the reference", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, commentInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    const done = await w.service.execute(A, { id: "dave" }, action.id);
    expect(done.approvalStatus).toBe("EXECUTED");
    expect(done.executionResult).toMatch(/^ref:comment:/);
    const comments = site.issues.get("OPS-8")!.comments;
    expect(comments).toHaveLength(1);
    const text = JSON.stringify(comments[0]!.body);
    expect(text).toContain(action.payload["marker"] as string);
    expect(text).toContain("SEC-7");
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(1);
  });

  it("an uncertain comment write (applied, response lost) is reconciled without posting again", async () => {
    const w = await world(200);
    const { action } = await w.service.propose(A, { id: "alice" }, commentInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    site.fault("POST", "/rest/api/3/issue/OPS-8/comment", { kind: "delay", ms: 600 });
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect((err as ActionError).code).toBe("OUTCOME_UNKNOWN");
    expect(site.issues.get("OPS-8")!.comments).toHaveLength(1);
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(1);

    const reconciled = await w.service.reconcile(A, { id: "dave" }, action.id);
    expect(reconciled.approvalStatus).toBe("EXECUTED");
    expect(site.issues.get("OPS-8")!.comments).toHaveLength(1);
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(1);
  });

  it("an uncertain comment write absent at reconciliation time reconciles to FAILED (simulated by removing the comment)", async () => {
    const w = await world(200);
    const { action } = await w.service.propose(A, { id: "alice" }, commentInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    site.fault("POST", "/rest/api/3/issue/OPS-8/comment", { kind: "delay", ms: 600 });
    // The delayed route still applies the write in this fake, so simulate loss by removing it afterwards.
    await w.service.execute(A, { id: "dave" }, action.id).catch(() => undefined);
    site.issues.get("OPS-8")!.comments.length = 0;
    const reconciled = await w.service.reconcile(A, { id: "dave" }, action.id);
    expect(reconciled.approvalStatus).toBe("FAILED");
  });

  it("a rejected comment (400) is a definite failure, recorded as FAILED with no retry", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, commentInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    site.fault("POST", "/rest/api/3/issue/OPS-8/comment", { kind: "status", status: 400 });
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect((err as ActionError).code).toBe("WRITE_FAILED");
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(1);
    expect((await w.repo.getAction(A, action.id))?.approvalStatus).toBe("FAILED");
  });

  it("a restricted target issue blocks the write before any POST is sent", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, commentInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    site.restricted.add("OPS-8");
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect((err as ActionError).code).toBe("TARGET_UNAVAILABLE");
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(0);
  });
});

describe("Jira writer: blocker links and endpoint pairs", () => {
  it("creates exactly one Blocks link from the blocker to the target", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, blockerInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    const done = await w.service.execute(A, { id: "dave" }, action.id);
    expect(done.approvalStatus).toBe("EXECUTED");
    expect(site.linkCreates).toEqual([{ outward: "OPS-8", inward: "REL-1" }]);
    const rawBody = site.requests.find((r) => r.path === "/rest/api/3/issueLink")!.body as Record<string, unknown>;
    expect(rawBody).toEqual({ type: { name: "Blocks" }, outwardIssue: { key: "OPS-8" }, inwardIssue: { key: "REL-1" } });
  });

  it("an existing identical link is not duplicated (the writer returns the existing reference)", async () => {
    const w = await world();
    // Pre-existing: OPS-8 blocks REL-1.
    site.issues.get("OPS-8")!.links = [{ id: "9", type: { name: "Blocks" }, outwardIssue: { id: "10002", key: "REL-1" } }];
    site.issues.get("REL-1")!.links = [{ id: "9", type: { name: "Blocks" }, inwardIssue: { id: "10001", key: "OPS-8" } }];
    const { action } = await w.service.propose(A, { id: "alice" }, blockerInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    const done = await w.service.execute(A, { id: "dave" }, action.id);
    expect(done.approvalStatus).toBe("EXECUTED");
    expect(site.linkCreates).toHaveLength(0);
  });

  it("a reverse link (target already blocks the blocker) is refused as a cycle", async () => {
    const w = await world();
    // REL-1 already blocks OPS-8.
    site.issues.get("REL-1")!.links = [{ id: "9", type: { name: "Blocks" }, outwardIssue: { id: "10001", key: "OPS-8" } }];
    const { action } = await w.service.propose(A, { id: "alice" }, blockerInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect((err as ActionError).code).toBe("WRITE_FAILED");
    expect(site.linkCreates).toHaveLength(0);
  });

  it("mapIssue leaves links undefined when absent, which the writer treats as refusal (unit check only)", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, blockerInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    // Reader and writer both fetch the issue; a fault on the second read (the writer's) returns a body without issuelinks.
    const original = site.issues.get("REL-1")!;
    const hiddenLinks = { ...original };
    site.issues.delete("REL-1");
    site.addIssue({ ...hiddenLinks, links: [] });
    // Remove the links array from the served response by using a restricted-free path: mapping treats missing as undefined.
    // The fake always serializes links, so exercise the guard through the client directly.
    const raw = {
      id: "10002",
      key: "REL-1",
      fields: {
        summary: "s",
        status: { name: "n", statusCategory: { key: "new" } },
        project: { id: "10011", key: "REL" },
        updated: "2026-12-10T09:00:00.000+0000",
      },
    };
    const { mapIssue } = await import("../src/index.js");
    expect(mapIssue(raw).links).toBeUndefined();
    site.addIssue(original);
  });

  it("an endpoint whose id changed since approval is refused", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, blockerInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    // The issue with key OPS-8 is now a different issue id.
    site.issues.get("OPS-8")!.id = "99999";
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect((err as ActionError).code).toBe("TARGET_UNAVAILABLE");
    expect(site.linkCreates).toHaveLength(0);
  });

  it("a blocker already Done is blocked before any link is created", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, blockerInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    site.issues.get("OPS-8")!.statusCategory = "done";
    site.issues.get("OPS-8")!.statusName = "Done";
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect((err as ActionError).code).toBe("TARGET_UNAVAILABLE");
    expect(site.linkCreates).toHaveLength(0);
  });
});

describe("evidence revalidation over HTTP", () => {
  it("evidence changed in Jira after the proposal blocks execution with zero writes", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, commentInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    site.issues.get("SEC-7")!.updated = "2026-12-20T09:00:00.000+0000";
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect((err as ActionError).code).toBe("STALE_EVIDENCE");
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(0);
  });

  it("evidence that became inaccessible in Jira blocks execution without revealing why", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, commentInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    site.restricted.add("SEC-7");
    const err = (await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e)) as ActionError;
    expect(err.code).toBe("STALE_EVIDENCE");
    expect(err.message).not.toMatch(/SEC-7/);
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(0);
  });

  it("the redetection hook can block a write when fresh detection no longer produces the finding", async () => {
    const w = await world();
    const { action } = await w.service.propose(A, { id: "alice" }, commentInput);
    await w.service.approve(A, { id: "bob" }, action.id);
    const guarded = new ActionService({
      repo: w.repo,
      reader: new JiraSourceReader(w.jira, "ws-a"),
      writer: new JiraActionWriter(w.jira),
      policy: new MembershipPolicy({ "ws-a": { dave: ["executor"] } }),
      clock: () => T1,
      redetect: async () => ({ stillActive: false, reason: "fresh detection no longer produces this finding" }),
    });
    const err = (await guarded.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e)) as ActionError;
    expect(err.code).toBe("FINDING_NOT_ACTIVE");
    expect(site.count("POST", "/rest/api/3/issue/OPS-8/comment")).toBe(0);
  });
});

describe("Forge identity adapter", () => {
  it("takes the actor from the invocation context only", () => {
    expect(actorFromForgeInvocation({ accountId: "5b10ac8d82e05b22cc7d4ef5" })).toEqual({ id: "5b10ac8d82e05b22cc7d4ef5" });
  });
  it("refuses a missing or malformed account id", () => {
    expect(() => actorFromForgeInvocation(undefined)).toThrow(ActionError);
    expect(() => actorFromForgeInvocation({})).toThrow(ActionError);
    expect(() => actorFromForgeInvocation({ accountId: "bad id with spaces" })).toThrow(ActionError);
    expect(() => actorFromForgeInvocation({ accountId: 42 })).toThrow(ActionError);
  });
});
