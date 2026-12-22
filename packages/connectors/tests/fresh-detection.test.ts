import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { runDetection, type Evidence, type Finding } from "@ghostline/core";
import { SqlRepository, SqliteClient, type Scope } from "@ghostline/storage";
import { ActionService, ActionError, MembershipPolicy } from "@ghostline/actions";
import { HttpClient, JiraClient, JiraActionWriter, JiraSourceReader, buildFreshSnapshot, createRedetectHook } from "../src/index.js";
import { FakeJiraSite, type SiteIssue } from "./fake-sites.js";

const AUTH = "Basic " + Buffer.from("bot@example.com:synthetic-token").toString("base64");
const T0 = new Date("2026-12-10T09:00:00.000Z");
const T1 = new Date("2026-12-21T10:00:00.000Z");
const JIRA_T0 = "2026-12-10T09:00:00.000+0000";
const A: Scope = { workspaceId: "ws-a" };
const noSleep = async () => undefined;
const site = new FakeJiraSite();
const open: { close(): Promise<void> }[] = [];

const base = (over: Partial<SiteIssue>): SiteIssue => ({
  id: "10001",
  key: "OPS-8",
  projectId: "10010",
  projectKey: "OPS",
  summary: "s",
  statusName: "In Progress",
  statusCategory: "indeterminate",
  updated: JIRA_T0,
  assignee: null,
  links: [],
  comments: [],
  ...over,
});

function seed(): void {
  site.issues.clear();
  site.restricted.clear();
  site.requests.length = 0;
  site.faults.clear();
  site.linkCreates.length = 0;
  site.addIssue(base({ id: "10001", key: "OPS-8", projectId: "10010", projectKey: "OPS" }));
  site.addIssue(
    base({ id: "10002", key: "REL-1", projectId: "10011", projectKey: "REL", issueType: "Release", statusName: "Ready for Release" }),
  );
  site.addIssue(
    base({
      id: "10003",
      key: "SEC-7",
      projectId: "10012",
      projectKey: "SEC",
      parentId: "10002",
      labels: ["security-review"],
      statusName: "In Review",
    }),
  );
}

beforeAll(() => site.start());
afterAll(async () => {
  while (open.length) await open.pop()!.close();
  await site.stop();
});
beforeEach(seed);

const jira = () =>
  new JiraClient(new HttpClient({ baseUrl: site.baseUrl, authHeader: AUTH, sleep: noSleep, timeoutMs: 2000, maxRetries: 2 }));

/** Builds the stored finding the production way: detection over live data, then persisted with its evidence. */
async function storeOriginalFinding(repo: SqlRepository): Promise<void> {
  const built = await buildFreshSnapshot(jira(), "ws-a", ["10001", "10002", "10003"], T1);
  if (!built.ok) throw new Error("setup: snapshot should build");
  const out = runDetection(built.snapshot);
  const f = out.findings.find((x) => x.finding.id === "RG-001:10002");
  if (!f) throw new Error("setup: RG-001 should be detected from live data");
  await repo.upsertFinding(A, f.finding, f.evidence);
}

async function world() {
  const dir = mkdtempSync(join(tmpdir(), "gl-fresh-"));
  const client = new SqliteClient(join(dir, "gl.sqlite"));
  open.push(client);
  const repo = new SqlRepository(client);
  await repo.migrate();
  await repo.ensureWorkspace({ id: "ws-a", name: "A", platform: "jira", installationId: "inst-a", createdAt: T0 });
  await storeOriginalFinding(repo);
  const j = jira();
  const hook = createRedetectHook({
    jira: j,
    workspaceId: "ws-a",
    now: () => T1,
    loadFinding: (scope, id) => repo.getFinding(scope, id),
  });
  const service = new ActionService({
    repo,
    reader: new JiraSourceReader(j, "ws-a"),
    writer: new JiraActionWriter(j),
    policy: new MembershipPolicy({ "ws-a": { alice: ["proposer"], bob: ["approver"], dave: ["executor"] } }),
    clock: () => T1,
    newId: () => randomUUID(),
    redetect: hook,
  });
  const input = {
    findingId: "RG-001:10002",
    operation: "ADD_EVIDENCE_COMMENT" as const,
    target: { issueId: "10002", issueKey: "REL-1", projectKey: "REL" },
  };
  return { repo, service, hook, input };
}

async function approvedAction(w: Awaited<ReturnType<typeof world>>) {
  const { action } = await w.service.propose(A, { id: "alice" }, w.input);
  await w.service.approve(A, { id: "bob" }, action.id);
  return action;
}

const codeOf = (e: unknown): string | undefined => (e instanceof ActionError ? e.code : undefined);
const commentWrites = () => site.count("POST", "/rest/api/3/issue/REL-1/comment");

describe("fresh detection: the original risk still exists", () => {
  it("re-detection confirms the finding and exactly one write is performed", async () => {
    const w = await world();
    const action = await approvedAction(w);
    const hookResult = await w.hook(A, "RG-001:10002");
    expect(hookResult.stillActive).toBe(true);
    const done = await w.service.execute(A, { id: "dave" }, action.id);
    expect(done.approvalStatus).toBe("EXECUTED");
    expect(commentWrites()).toBe(1);
  });
});

describe("fresh detection: the risk has gone, so the write is blocked", () => {
  it("review completed in Jira (updated timestamp unchanged) blocks execution with zero writes", async () => {
    const w = await world();
    const action = await approvedAction(w);
    // Status changes without touching the timestamp, so only re-detection can catch it.
    site.issues.get("SEC-7")!.statusName = "Done";
    site.issues.get("SEC-7")!.statusCategory = "done";
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect(codeOf(err)).toBe("FINDING_NOT_ACTIVE");
    expect(commentWrites()).toBe(0);
    expect((await w.repo.getAction(A, action.id))?.approvalStatus).toBe("FAILED");
  });

  it("release moved out of its ready status blocks execution with zero writes", async () => {
    const w = await world();
    const action = await approvedAction(w);
    site.issues.get("REL-1")!.statusName = "Planning";
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect(codeOf(err)).toBe("FINDING_NOT_ACTIVE");
    expect(commentWrites()).toBe(0);
  });

  it("the review issue removed from the release (parent cleared) blocks execution", async () => {
    const w = await world();
    const action = await approvedAction(w);
    site.issues.get("SEC-7")!.parentId = undefined;
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect(codeOf(err)).toBe("FINDING_NOT_ACTIVE");
    expect(commentWrites()).toBe(0);
  });
});

describe("evidence, permission and availability changes", () => {
  it("evidence changed in Jira is refused by the staleness check even when the risk still exists", async () => {
    const w = await world();
    const action = await approvedAction(w);
    site.issues.get("SEC-7")!.updated = "2026-12-20T09:00:00.000+0000";
    expect((await w.hook(A, "RG-001:10002")).stillActive).toBe(true);
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect(codeOf(err)).toBe("STALE_EVIDENCE");
    expect(commentWrites()).toBe(0);
  });

  it("a review that became inaccessible blocks execution, and the message does not name it", async () => {
    const w = await world();
    const action = await approvedAction(w);
    site.restricted.add("SEC-7");
    const result = await w.hook(A, "RG-001:10002");
    expect(result.stillActive).toBe(false);
    expect(result.reason).toBe("an evidence record is no longer accessible");
    expect(result.reason).not.toMatch(/SEC-7/);
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect(codeOf(err)).toBe("FINDING_NOT_ACTIVE");
    expect(commentWrites()).toBe(0);
  });

  it("an evidence issue that disappeared blocks execution", async () => {
    const w = await world();
    const action = await approvedAction(w);
    site.issues.delete("SEC-7");
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect(codeOf(err)).toBe("FINDING_NOT_ACTIVE");
    expect(commentWrites()).toBe(0);
  });

  it("when Jira cannot be reached during re-detection, execution is blocked and does not stay EXECUTING", async () => {
    const w = await world();
    const action = await approvedAction(w);
    site.fault(
      "GET",
      "/rest/api/3/issue/10003",
      { kind: "status", status: 500 },
      { kind: "status", status: 500 },
      { kind: "status", status: 500 },
      { kind: "status", status: 500 },
    );
    const err = await w.service.execute(A, { id: "dave" }, action.id).catch((e: unknown) => e);
    expect(codeOf(err)).toBe("FINDING_NOT_ACTIVE");
    expect((await w.repo.getAction(A, action.id))?.approvalStatus).toBe("FAILED");
    expect(commentWrites()).toBe(0);
  });
});

describe("fail-closed behaviour of the hook", () => {
  it("refuses a rule that cannot be re-detected (KI-001) without reading Jira", async () => {
    const w = await world();
    const ki: Finding = {
      id: "KI-001:auth",
      workspaceId: "ws-a",
      detectorType: "KNOWLEDGE_ISLAND",
      ruleId: "KI-001",
      ruleVersion: 1,
      severity: "HIGH",
      status: "OPEN",
      summary: "s",
      explanation: "e",
      confidence: "MEDIUM",
      createdAt: T0,
      updatedAt: T0,
    };
    const ev: Evidence = {
      id: "KI-001:auth#10001",
      findingId: "KI-001:auth",
      sourceType: "JIRA_ISSUE",
      sourceId: "10001",
      sourceUpdatedAt: T0,
      capturedAt: T0,
    };
    await w.repo.upsertFinding(A, ki, [ev]);
    const before = site.requests.length;
    const result = await w.hook(A, "KI-001:auth");
    expect(result.stillActive).toBe(false);
    expect(result.reason).toMatch(/KI-001/);
    expect(site.requests.length).toBe(before);
  });

  it("refuses a request from another workspace scope", async () => {
    const w = await world();
    const result = await w.hook({ workspaceId: "ws-b" }, "RG-001:10002");
    expect(result.stillActive).toBe(false);
    expect(result.reason).toBe("workspace mismatch");
  });

  it("an unknown finding id is refused", async () => {
    const w = await world();
    expect((await w.hook(A, "RG-001:nope")).stillActive).toBe(false);
  });
});

describe("snapshot reconstruction from live Jira", () => {
  it("normalizes links into BLOCKS edges with the blocker as source", async () => {
    site.issues.get("OPS-8")!.links = [{ id: "77", type: { name: "Blocks" }, outwardIssue: { id: "10002", key: "REL-1" } }];
    const built = await buildFreshSnapshot(jira(), "ws-a", ["10001", "10002"], T1);
    if (!built.ok) throw new Error("expected ok");
    const link = built.snapshot.links.find((l) => l.id === "77");
    expect(link).toMatchObject({ linkType: "BLOCKS", sourceIssueId: "10001", targetIssueId: "10002" });
  });

  it("omits records that are not visible, and includes no descriptions it did not fetch", async () => {
    site.restricted.add("SEC-7");
    const built = await buildFreshSnapshot(jira(), "ws-a", ["10001"], T1);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.snapshot.issues.map((i) => i.key)).not.toContain("SEC-7");
    expect(built.snapshot.issues.every((i) => i.description === undefined)).toBe(true);
  });
});
