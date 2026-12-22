import { describe, it, expect, afterEach } from "vitest";
import { SqlRepository, SqliteClient, StorageError } from "../src/index.js";
import { action, audit, evidence, finding, relationship, T0, T1, tempDbPath } from "./fixtures.js";

const WS_A = { id: "ws-a", name: "Acme", platform: "jira" as const, installationId: "inst-a", createdAt: T0 };
const WS_B = { id: "ws-b", name: "Beta", platform: "jira" as const, installationId: "inst-b", createdAt: T0 };
const scopeA = { workspaceId: "ws-a" };
const scopeB = { workspaceId: "ws-b" };

const open: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});

async function openRepo(path: string): Promise<SqlRepository> {
  const client = new SqliteClient(path);
  open.push(client);
  const repo = new SqlRepository(client);
  await repo.migrate();
  return repo;
}

async function seeded(path: string): Promise<SqlRepository> {
  const repo = await openRepo(path);
  await repo.ensureWorkspace(WS_A);
  await repo.ensureWorkspace(WS_B);
  return repo;
}

describe("workspaces", () => {
  it("one installation maps to one workspace; a second request returns the existing one", async () => {
    const repo = await seeded(tempDbPath());
    const again = await repo.ensureWorkspace({ ...WS_A, id: "ws-other", name: "Other" });
    expect(again.id).toBe("ws-a");
    expect((await repo.getWorkspaceByInstallation("inst-a"))?.name).toBe("Acme");
    expect(await repo.getWorkspaceByInstallation("missing")).toBeNull();
  });
});

describe("findings and evidence CRUD", () => {
  it("creates, reads back and lists a finding with its evidence", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    await repo.upsertFinding(scopeA, f, [evidence(f.id)]);
    const got = await repo.getFinding(scopeA, f.id);
    expect(got?.finding).toEqual(f);
    expect(got?.evidence).toHaveLength(1);
    expect(await repo.listFindings(scopeA)).toEqual([f]);
  });

  it("filters by status and detector type", async () => {
    const repo = await seeded(tempDbPath());
    await repo.upsertFinding(scopeA, finding({ id: "RG-001:a" }), []);
    await repo.upsertFinding(
      scopeA,
      finding({ id: "HD-002:b", ruleId: "HD-002", detectorType: "HIDDEN_DEPENDENCY", status: "NEEDS_RECHECK" }),
      [],
    );
    expect((await repo.listFindings(scopeA, { status: "NEEDS_RECHECK" })).map((f) => f.id)).toEqual(["HD-002:b"]);
    expect((await repo.listFindings(scopeA, { detectorType: "REALITY_GAP" })).map((f) => f.id)).toEqual(["RG-001:a"]);
  });

  it("updates status through allowed transitions and rejects invalid ones", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    await repo.upsertFinding(scopeA, f, []);
    expect(await repo.updateFindingStatus(scopeA, f.id, "INVESTIGATING", T1)).toBe(true);
    expect((await repo.getFinding(scopeA, f.id))?.finding.status).toBe("INVESTIGATING");
    expect(await repo.updateFindingStatus(scopeA, f.id, "INVESTIGATING", T1)).toBe(true); // idempotent
    await expect(repo.updateFindingStatus(scopeA, f.id, "DISMISSED", T1)).resolves.toBe(true);
    await expect(repo.updateFindingStatus(scopeA, f.id, "CONFIRMED", T1)).rejects.toMatchObject({ code: "INVALID_RECORD" });
    expect(await repo.updateFindingStatus(scopeA, "missing", "CONFIRMED", T1)).toBe(false);
  });

  it("re-writing the same finding is idempotent and never duplicates evidence", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    await repo.upsertFinding(scopeA, f, [evidence(f.id)]);
    await repo.upsertFinding(scopeA, f, [evidence(f.id)]);
    expect(await repo.listFindings(scopeA)).toHaveLength(1);
    expect((await repo.getFinding(scopeA, f.id))?.evidence).toHaveLength(1);
  });

  it("deleting a finding removes its evidence", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    await repo.upsertFinding(scopeA, f, [evidence(f.id)]);
    expect(await repo.deleteFinding(scopeA, f.id)).toBe(true);
    expect(await repo.getFinding(scopeA, f.id)).toBeNull();
    expect(await repo.deleteFinding(scopeA, f.id)).toBe(false);
  });
});

describe("exact evidence survives storage and retrieval", () => {
  it("preserves offsets, excerpt bytes, URL, truncation flag and millisecond timestamps", async () => {
    const path = tempDbPath();
    const repo = await seeded(path);
    const f = finding();
    const ev = evidence(f.id, { truncated: true, excerpt: "A\r\nB  héllo ✓\t" });
    await repo.upsertFinding(scopeA, f, [ev]);
    await repo.close();

    // Restart: a new connection to the same file.
    const again = await openRepo(path);
    const got = (await again.getFinding(scopeA, f.id))!.evidence[0]!;
    expect(got).toEqual(ev);
    expect(got.excerpt).toBe("A\r\nB  héllo ✓\t");
    expect(got.location).toEqual({ field: "comment", start: 12, end: 48 });
    expect(got.sourceUpdatedAt?.toISOString()).toBe(T0.toISOString());
    expect(got.sourceUrl).toBe("https://example.atlassian.net/browse/SEC-7?focusedCommentId=10001");
  });

  it("evidence without optional fields round-trips without invented values", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    const bare = { id: `${f.id}#L1`, findingId: f.id, sourceType: "JIRA_LINK" as const, sourceId: "L1", capturedAt: T1 };
    await repo.upsertFinding(scopeA, f, [bare]);
    expect((await repo.getFinding(scopeA, f.id))?.evidence[0]).toEqual(bare);
  });
});

describe("relationships", () => {
  it("create, read, update and delete", async () => {
    const repo = await seeded(tempDbPath());
    await repo.upsertRelationship(scopeA, relationship("a"));
    expect(await repo.listRelationships(scopeA)).toEqual([relationship("a")]);
    await repo.upsertRelationship(scopeA, relationship("a", { relationshipType: "DEPENDS_ON" }));
    expect((await repo.listRelationships(scopeA))[0]?.relationshipType).toBe("DEPENDS_ON");
    expect(await repo.deleteRelationship(scopeA, "rel-a")).toBe(true);
    expect(await repo.listRelationships(scopeA)).toEqual([]);
  });
});

describe("action proposals", () => {
  it("creates, is idempotent per key, and updates approval state", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    await repo.upsertFinding(scopeA, f, []);
    const first = await repo.createAction(scopeA, action(f.id));
    expect(first.created).toBe(true);
    const second = await repo.createAction(scopeA, action(f.id, { id: "act-2" }));
    expect(second.created).toBe(false);
    expect(second.action.id).toBe("act-1");
    expect(await repo.listActions(scopeA)).toHaveLength(1);

    expect(await repo.updateAction(scopeA, "act-1", { approvalStatus: "APPROVED", approvedBy: "user-1" })).toBe(true);
    const got = await repo.getAction(scopeA, "act-1");
    expect(got?.approvalStatus).toBe("APPROVED");
    expect(got?.approvedBy).toBe("user-1");
    expect(got?.payload).toEqual({ body: "Evidence-linked note", refs: ["SEC-7"] });
  });

  it("refuses an action for a finding that does not exist in the workspace", async () => {
    const repo = await seeded(tempDbPath());
    await expect(repo.createAction(scopeA, action("no-such-finding"))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("audit history", () => {
  it("appends and lists events in time order", async () => {
    const repo = await seeded(tempDbPath());
    await repo.appendAudit(scopeA, audit("ws-a", { id: "a2", timestamp: T1 }));
    await repo.appendAudit(scopeA, audit("ws-a", { id: "a1", timestamp: T0 }));
    expect((await repo.listAudit(scopeA)).map((e) => e.id)).toEqual(["a1", "a2"]);
  });

  it("cannot be updated or deleted, even with direct SQL", async () => {
    const path = tempDbPath();
    const repo = await seeded(path);
    await repo.appendAudit(scopeA, audit("ws-a"));
    const raw = new SqliteClient(path);
    open.push(raw);
    await expect(raw.run("UPDATE audit_events SET outcome = 'FAILURE'")).rejects.toThrow(/append-only/);
    await expect(raw.run("DELETE FROM audit_events")).rejects.toThrow(/append-only/);
    expect((await repo.listAudit(scopeA))[0]?.outcome).toBe("SUCCESS");
  });
});

describe("workspace isolation", () => {
  it("data written in one workspace is invisible from another", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    await repo.upsertFinding(scopeA, f, [evidence(f.id)]);
    await repo.upsertRelationship(scopeA, relationship("a"));
    await repo.createAction(scopeA, action(f.id));
    await repo.appendAudit(scopeA, audit("ws-a"));

    expect(await repo.getFinding(scopeB, f.id)).toBeNull();
    expect(await repo.listFindings(scopeB)).toEqual([]);
    expect(await repo.listRelationships(scopeB)).toEqual([]);
    expect(await repo.listActions(scopeB)).toEqual([]);
    expect(await repo.getAction(scopeB, "act-1")).toBeNull();
    expect(await repo.listAudit(scopeB)).toEqual([]);
  });

  it("cannot update or delete another workspace's records", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    await repo.upsertFinding(scopeA, f, []);
    expect(await repo.updateFindingStatus(scopeB, f.id, "INVESTIGATING", T1)).toBe(false);
    expect(await repo.deleteFinding(scopeB, f.id)).toBe(false);
    expect((await repo.getFinding(scopeA, f.id))?.finding.status).toBe("OPEN");
  });

  it("refuses to write a record that belongs to another workspace", async () => {
    const repo = await seeded(tempDbPath());
    await expect(repo.upsertFinding(scopeB, finding({ workspaceId: "ws-a" }), [])).rejects.toMatchObject({ code: "CROSS_WORKSPACE_WRITE" });
    await expect(repo.appendAudit(scopeB, audit("ws-a"))).rejects.toMatchObject({ code: "CROSS_WORKSPACE_WRITE" });
  });

  it("refuses to overwrite a finding id owned by another workspace", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    await repo.upsertFinding(scopeA, f, []);
    await expect(repo.upsertFinding(scopeB, finding({ workspaceId: "ws-b" }), [])).rejects.toMatchObject({ code: "CROSS_WORKSPACE_WRITE" });
    expect((await repo.getFinding(scopeA, f.id))?.finding.workspaceId).toBe("ws-a");
  });

  it("same idempotency key in two workspaces does not collide", async () => {
    const repo = await seeded(tempDbPath());
    const fa = finding();
    const fb = finding({ id: "RG-001:b", workspaceId: "ws-b" });
    await repo.upsertFinding(scopeA, fa, []);
    await repo.upsertFinding(scopeB, fb, []);
    expect((await repo.createAction(scopeA, action(fa.id))).created).toBe(true);
    expect((await repo.createAction(scopeB, action(fb.id, { id: "act-b" }))).created).toBe(true);
  });
});

describe("persistence across restarts", () => {
  it("findings, evidence, relationships, actions and audit survive closing and reopening the database", async () => {
    const path = tempDbPath();
    let repo = await seeded(path);
    const f = finding();
    await repo.upsertFinding(scopeA, f, [evidence(f.id)]);
    await repo.upsertRelationship(scopeA, relationship("a"));
    await repo.createAction(scopeA, action(f.id));
    await repo.appendAudit(scopeA, audit("ws-a"));
    await repo.close();
    open.length = 0;

    repo = await openRepo(path);
    expect((await repo.getFinding(scopeA, f.id))?.finding).toEqual(f);
    expect((await repo.getFinding(scopeA, f.id))?.evidence).toHaveLength(1);
    expect(await repo.listRelationships(scopeA)).toHaveLength(1);
    expect(await repo.getAction(scopeA, "act-1")).not.toBeNull();
    expect(await repo.listAudit(scopeA)).toHaveLength(1);
    expect((await repo.getWorkspaceByInstallation("inst-a"))?.id).toBe("ws-a");
  });

  it("reopening runs no migrations again", async () => {
    const path = tempDbPath();
    const first = await openRepo(path);
    await first.close();
    open.length = 0;
    const second = await openRepo(path);
    expect(await second.schemaVersion()).toBe(1);
    expect((await second.migrate()).applied).toEqual([]);
  });
});

describe("error handling", () => {
  it("rejects an invalid finding with INVALID_RECORD and writes nothing", async () => {
    const repo = await seeded(tempDbPath());
    const bad = { ...finding(), ruleId: "XX-999" } as unknown as Parameters<typeof repo.upsertFinding>[1];
    await expect(repo.upsertFinding(scopeA, bad, [])).rejects.toBeInstanceOf(StorageError);
    expect(await repo.listFindings(scopeA)).toEqual([]);
  });

  it("rejects evidence that references a different finding", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    await expect(repo.upsertFinding(scopeA, f, [evidence("other")])).rejects.toMatchObject({ code: "INVALID_RECORD" });
    expect(await repo.getFinding(scopeA, f.id)).toBeNull();
  });

  it("a failing write inside a transaction leaves no partial data", async () => {
    const repo = await seeded(tempDbPath());
    const f = finding();
    const good = evidence(f.id);
    const broken = { ...good, id: `${f.id}#bad`, location: { field: "comment" as const, start: 9, end: 2 } };
    await expect(repo.upsertFinding(scopeA, f, [good, broken as typeof good])).rejects.toBeInstanceOf(StorageError);
    expect(await repo.getFinding(scopeA, f.id)).toBeNull();
  });

  it("an invalid workspace record is rejected", async () => {
    const repo = await openRepo(tempDbPath());
    await expect(repo.ensureWorkspace({ ...WS_A, platform: "bogus" as "jira" })).rejects.toMatchObject({ code: "INVALID_RECORD" });
  });
});
