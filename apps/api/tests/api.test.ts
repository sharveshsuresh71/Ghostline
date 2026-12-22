import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp, type GhostlineApp } from "../src/app.js";
import { makeIssuer } from "./support.js";

const dirs: string[] = [];
const apps: GhostlineApp[] = [];
const newDir = () => {
  const d = mkdtempSync(join(tmpdir(), "gl-api-"));
  dirs.push(d);
  return d;
};
const as = (user: string) => ({ "x-ghostline-user": user });

async function start(dir = newDir(), env: "development" | "production" = "development") {
  const gl = await buildApp({ dbPath: join(dir, "gl.sqlite"), dataDir: dir, env });
  apps.push(gl);
  return gl;
}

beforeEach(() => undefined);
afterEach(async () => {
  while (apps.length)
    await apps
      .pop()!
      .close()
      .catch(() => undefined);
});

async function seeded() {
  const gl = await start();
  const res = await gl.app.inject({ method: "POST", url: "/api/demo/seed", headers: as("demo-bob") });
  expect(res.statusCode).toBe(200);
  return gl;
}

describe("seeding and the four detectors", () => {
  it("the synthetic dataset produces findings from all four detector families", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({ method: "GET", url: "/api/overview", headers: as("demo-alice") });
    const body = res.json();
    expect(body.dataset).toBe("SYNTHETIC");
    expect(body.findingsByDetector.REALITY_GAP).toBeGreaterThan(0);
    expect(body.findingsByDetector.HIDDEN_DEPENDENCY).toBeGreaterThan(0);
    expect(body.findingsByDetector.KNOWLEDGE_ISLAND).toBeGreaterThan(0);
    expect(body.findingsByDetector.SILENT_RISK).toBeGreaterThan(0);
    expect(body.crossProjectChains).toBeGreaterThan(0);
  });

  it("each seeded risk is present by rule id", async () => {
    const gl = await seeded();
    const list = (await gl.app.inject({ method: "GET", url: "/api/findings", headers: as("demo-alice") })).json().items as {
      ruleId: string;
    }[];
    const rules = new Set(list.map((f) => f.ruleId));
    for (const r of ["RG-001", "RG-002", "RG-003", "HD-001", "HD-002", "HD-003", "KI-001", "KI-003", "SR-001", "SR-002", "SR-003"]) {
      expect(rules.has(r), `expected ${r}`).toBe(true);
    }
  });

  it("findings persist as stored rows, not recomputed on each read", async () => {
    const gl = await seeded();
    const first = (await gl.app.inject({ method: "GET", url: "/api/findings", headers: as("demo-alice") })).json().total;
    const second = (await gl.app.inject({ method: "GET", url: "/api/findings", headers: as("demo-alice") })).json().total;
    expect(first).toBe(second);
    expect(first).toBeGreaterThan(0);
  });
});

describe("findings explorer and investigation", () => {
  it("filters by detector and severity", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({ method: "GET", url: "/api/findings?detector=SILENT_RISK", headers: as("demo-alice") });
    const items = res.json().items as { detectorType: string }[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((f) => f.detectorType === "SILENT_RISK")).toBe(true);
    const high = (await gl.app.inject({ method: "GET", url: "/api/findings?severity=HIGH", headers: as("demo-alice") })).json().items as {
      severity: string;
    }[];
    expect(high.every((f) => f.severity === "HIGH")).toBe(true);
  });

  it("returns original evidence with exact offsets, timestamps and source references", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({ method: "GET", url: "/api/findings/SR-001:p3", headers: as("demo-alice") });
    expect(res.statusCode).toBe(200);
    const ev = res.json().evidence[0];
    expect(ev.excerpt).toBe("Still unresolved: vendor delay on the sandbox certificate.");
    expect(ev.location.field).toBe("description");
    expect(ev.sourceUrl).toMatch(/PAY-5/);
    expect(ev.sourceUpdatedAt).toBeTruthy();
  });

  it("a finding id that does not exist is a 404", async () => {
    const gl = await seeded();
    expect((await gl.app.inject({ method: "GET", url: "/api/findings/NOPE", headers: as("demo-alice") })).statusCode).toBe(404);
  });

  it("graph returns the cross-project chain around OPS-8", async () => {
    const gl = await seeded();
    const body = (await gl.app.inject({ method: "GET", url: "/api/graph?issueKey=OPS-8", headers: as("demo-alice") })).json();
    const keys = body.nodes.map((n: { key: string }) => n.key).sort();
    expect(keys).toEqual(["OPS-8", "PAY-3", "REL-1"]);
    expect(body.edges).toHaveLength(2);
  });
});

describe("approval workflow end to end", () => {
  it("investigation, proposal, approval, execution and audit, with exactly one synthetic write", async () => {
    const gl = await seeded();
    const propose = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: as("demo-alice"),
      payload: {
        findingId: "RG-001:r1",
        operation: "ADD_EVIDENCE_COMMENT",
        target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" },
      },
    });
    expect(propose.statusCode).toBe(201);
    const id = propose.json().action.id;
    const approve = await gl.app.inject({ method: "POST", url: `/api/actions/${id}/approve`, headers: as("demo-bob") });
    expect(approve.json().approvalStatus).toBe("APPROVED");
    const exec = await gl.app.inject({ method: "POST", url: `/api/actions/${id}/execute`, headers: as("demo-dave") });
    expect(exec.statusCode).toBe(200);
    expect(exec.json().approvalStatus).toBe("EXECUTED");
    expect(gl.source.state.writes.filter((w) => w.marker === propose.json().action.payload.marker)).toHaveLength(1);
    const audit = (await gl.app.inject({ method: "GET", url: "/api/audit", headers: as("demo-alice") })).json();
    const types = audit.items.map((e: { actionType: string }) => e.actionType);
    for (const t of ["PROPOSAL_CREATED", "APPROVED", "EXECUTION_ATTEMPTED", "EXECUTION_SUCCESS"]) expect(types).toContain(t);
    expect(audit.immutable).toBe(true);
  });

  it("rejection leads to no write, and a later execute is refused", async () => {
    const gl = await seeded();
    const before = gl.source.state.writes.length;
    const { action } = (
      await gl.app.inject({
        method: "POST",
        url: "/api/actions",
        headers: as("demo-alice"),
        payload: {
          findingId: "SR-001:p3",
          operation: "ADD_EVIDENCE_COMMENT",
          target: { issueId: "p3", issueKey: "PAY-5", projectKey: "PAY" },
        },
      })
    ).json();
    const rej = await gl.app.inject({
      method: "POST",
      url: `/api/actions/${action.id}/reject`,
      headers: as("demo-bob"),
      payload: { reason: "not needed" },
    });
    expect(rej.json().approvalStatus).toBe("REJECTED");
    const exec = await gl.app.inject({ method: "POST", url: `/api/actions/${action.id}/execute`, headers: as("demo-dave") });
    expect(exec.statusCode).toBe(422);
    expect(gl.source.state.writes.length).toBe(before);
  });

  it("a source change between approval and execution blocks the write and is audited", async () => {
    const gl = await seeded();
    const { action } = (
      await gl.app.inject({
        method: "POST",
        url: "/api/actions",
        headers: as("demo-alice"),
        payload: {
          findingId: "RG-001:r1",
          operation: "ADD_EVIDENCE_COMMENT",
          target: { issueId: "s1", issueKey: "SEC-7", projectKey: "SEC" },
        },
      })
    ).json();
    await gl.app.inject({ method: "POST", url: `/api/actions/${action.id}/approve`, headers: as("demo-bob") });
    const change = await gl.app.inject({
      method: "POST",
      url: "/api/demo/mutate",
      headers: as("demo-bob"),
      payload: { issueKey: "SEC-7", status: "Done", statusCategory: "DONE" },
    });
    expect(change.statusCode).toBe(200);
    const writesBefore = gl.source.state.writes.length;
    const exec = await gl.app.inject({ method: "POST", url: `/api/actions/${action.id}/execute`, headers: as("demo-dave") });
    expect(exec.statusCode).toBe(422);
    expect(exec.json().error).toBe("FINDING_NOT_ACTIVE");
    expect(gl.source.state.writes.length).toBe(writesBefore);
    const audit = (await gl.app.inject({ method: "GET", url: "/api/audit", headers: as("demo-alice") })).json();
    expect(audit.items.map((e: { actionType: string }) => e.actionType)).toContain("EXECUTION_BLOCKED");
  });
});

describe("authentication and authorization", () => {
  it("requests without a known development identity are refused", async () => {
    const gl = await seeded();
    expect((await gl.app.inject({ method: "GET", url: "/api/overview" })).statusCode).toBe(401);
    expect((await gl.app.inject({ method: "GET", url: "/api/overview", headers: as("mallory") })).statusCode).toBe(401);
  });

  it("a viewer cannot approve (403)", async () => {
    const gl = await seeded();
    const { action } = (
      await gl.app.inject({
        method: "POST",
        url: "/api/actions",
        headers: as("demo-alice"),
        payload: {
          findingId: "SR-001:p3",
          operation: "ADD_EVIDENCE_COMMENT",
          target: { issueId: "p3", issueKey: "PAY-5", projectKey: "PAY" },
        },
      })
    ).json();
    expect((await gl.app.inject({ method: "POST", url: `/api/actions/${action.id}/approve`, headers: as("demo-carol") })).statusCode).toBe(
      403,
    );
  });

  it("self-approval is refused (403)", async () => {
    const gl = await seeded();
    const { action } = (
      await gl.app.inject({
        method: "POST",
        url: "/api/actions",
        headers: as("demo-pat"),
        payload: {
          findingId: "SR-001:p3",
          operation: "ADD_EVIDENCE_COMMENT",
          target: { issueId: "p3", issueKey: "PAY-5", projectKey: "PAY" },
        },
      })
    ).json();
    expect((await gl.app.inject({ method: "POST", url: `/api/actions/${action.id}/approve`, headers: as("demo-pat") })).statusCode).toBe(
      403,
    );
  });

  it("production mode disables development identity entirely", async () => {
    // Production requires a sign-in configuration, so a test issuer is supplied here.
    const gl = await buildApp({ dbPath: join(newDir(), "gl.sqlite"), env: "production", oidc: (await makeIssuer()).oidc });
    apps.push(gl);
    expect((await gl.app.inject({ method: "GET", url: "/api/overview", headers: as("demo-alice") })).statusCode).toBe(401);
    expect((await gl.app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    expect((await gl.app.inject({ method: "POST", url: "/api/demo/seed", headers: as("demo-alice") })).statusCode).toBe(401);
  });
});

describe("validation and errors", () => {
  it("rejects a malformed proposal with 400 and field detail", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: as("demo-alice"),
      payload: { findingId: "", operation: "NOPE" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("VALIDATION_FAILED");
  });

  it("rejects unknown fields in the proposal (strict schema)", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: as("demo-alice"),
      payload: {
        findingId: "SR-001:p3",
        operation: "ADD_EVIDENCE_COMMENT",
        target: { issueId: "p3", issueKey: "PAY-5", projectKey: "PAY" },
        actor: "demo-bob",
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("the actor cannot be supplied in the body; the header decides", async () => {
    const gl = await seeded();
    const { action } = (
      await gl.app.inject({
        method: "POST",
        url: "/api/actions",
        headers: as("demo-alice"),
        payload: {
          findingId: "SR-001:p3",
          operation: "ADD_EVIDENCE_COMMENT",
          target: { issueId: "p3", issueKey: "PAY-5", projectKey: "PAY" },
        },
      })
    ).json();
    expect(action.payload.proposedBy).toBe("demo-alice");
  });

  it("an invalid detection setting is rejected and not saved", async () => {
    const gl = await seeded();
    const bad = await gl.app.inject({
      method: "PUT",
      url: "/api/settings/detection",
      headers: as("demo-bob"),
      payload: { concentrationThreshold: 2 },
    });
    expect(bad.statusCode).toBe(400);
    const good = await gl.app.inject({
      method: "PUT",
      url: "/api/settings/detection",
      headers: as("demo-bob"),
      payload: { criticalComponents: ["auth", "billing"] },
    });
    expect(good.statusCode).toBe(200);
    expect(good.json().detection.criticalComponents).toEqual(["auth", "billing"]);
  });

  it("unknown setting keys are rejected", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({ method: "PUT", url: "/api/settings/detection", headers: as("demo-bob"), payload: { notAKey: 1 } });
    expect(res.statusCode).toBe(400);
  });
});

describe("restart persistence", () => {
  it("findings, actions, audit, synthetic source state and settings survive a restart", async () => {
    const dir = newDir();
    let gl = await start(dir);
    await gl.app.inject({ method: "POST", url: "/api/demo/seed", headers: as("demo-bob") });
    const { action } = (
      await gl.app.inject({
        method: "POST",
        url: "/api/actions",
        headers: as("demo-alice"),
        payload: {
          findingId: "RG-001:r1",
          operation: "ADD_EVIDENCE_COMMENT",
          target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" },
        },
      })
    ).json();
    await gl.app.inject({ method: "POST", url: `/api/actions/${action.id}/approve`, headers: as("demo-bob") });
    await gl.app.inject({ method: "POST", url: `/api/actions/${action.id}/execute`, headers: as("demo-dave") });
    await gl.app.inject({ method: "PUT", url: "/api/settings/detection", headers: as("demo-bob"), payload: { minContributionEvents: 4 } });
    const findingsBefore = (await gl.app.inject({ method: "GET", url: "/api/findings", headers: as("demo-alice") })).json().total;
    const auditBefore = (await gl.app.inject({ method: "GET", url: "/api/audit?limit=500", headers: as("demo-alice") })).json().total;
    await gl.close();
    apps.length = 0;

    gl = await start(dir);
    expect((await gl.app.inject({ method: "GET", url: "/api/findings", headers: as("demo-alice") })).json().total).toBe(findingsBefore);
    expect(
      (await gl.app.inject({ method: "GET", url: `/api/actions/${action.id}`, headers: as("demo-alice") })).json().approvalStatus,
    ).toBe("EXECUTED");
    expect((await gl.app.inject({ method: "GET", url: "/api/audit?limit=500", headers: as("demo-alice") })).json().total).toBe(auditBefore);
    expect(gl.source.state.writes.length).toBeGreaterThan(0);
    expect(
      (await gl.app.inject({ method: "GET", url: "/api/settings", headers: as("demo-alice") })).json().detection.minContributionEvents,
    ).toBe(4);
  });
});

describe("investigation status controls", () => {
  it("moves a finding through an allowed transition and audits it", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "POST",
      url: "/api/findings/SR-001:p3/status",
      headers: as("demo-alice"),
      payload: { status: "INVESTIGATING" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("INVESTIGATING");
    const audit = (await gl.app.inject({ method: "GET", url: "/api/audit", headers: as("demo-alice") })).json();
    expect(audit.items.map((e: { actionType: string }) => e.actionType)).toContain("FINDING_STATUS_CHANGED");
  });

  it("refuses an invalid transition with 422 and leaves the finding unchanged", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "POST",
      url: "/api/findings/SR-001:p3/status",
      headers: as("demo-alice"),
      payload: { status: "RESOLVED" },
    });
    expect(res.statusCode).toBe(422);
    const current = (await gl.app.inject({ method: "GET", url: "/api/findings/SR-001:p3", headers: as("demo-alice") })).json();
    expect(current.finding.status).toBe("OPEN");
  });

  it("an unknown status value is rejected with 400", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "POST",
      url: "/api/findings/SR-001:p3/status",
      headers: as("demo-alice"),
      payload: { status: "PWNED" },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("security regressions", () => {
  it("a viewer cannot change investigation status, and the finding is unchanged", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "POST",
      url: "/api/findings/SR-001:p3/status",
      headers: as("demo-carol"),
      payload: { status: "INVESTIGATING" },
    });
    expect(res.statusCode).toBe(403);
    const current = (await gl.app.inject({ method: "GET", url: "/api/findings/SR-001:p3", headers: as("demo-alice") })).json();
    expect(current.finding.status).toBe("OPEN");
  });

  it("a viewer cannot change detector configuration", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "PUT",
      url: "/api/settings/detection",
      headers: as("demo-carol"),
      payload: { minContributionEvents: 99 },
    });
    expect(res.statusCode).toBe(403);
    const cfg = (await gl.app.inject({ method: "GET", url: "/api/settings", headers: as("demo-alice") })).json();
    expect(cfg.detection.minContributionEvents).not.toBe(99);
  });

  it("a proposer (not an approver) cannot change detector configuration", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "PUT",
      url: "/api/settings/detection",
      headers: as("demo-alice"),
      payload: { minContributionEvents: 7 },
    });
    expect(res.statusCode).toBe(403);
  });

  it("a viewer cannot mutate the synthetic source or reset the demo", async () => {
    const gl = await seeded();
    const mutate = await gl.app.inject({
      method: "POST",
      url: "/api/demo/mutate",
      headers: as("demo-carol"),
      payload: { issueKey: "SEC-7", status: "Done", statusCategory: "DONE" },
    });
    const reset = await gl.app.inject({ method: "POST", url: "/api/demo/reset", headers: as("demo-carol") });
    expect(mutate.statusCode).toBe(403);
    expect(reset.statusCode).toBe(403);
  });

  it("an unknown identity cannot change status or settings", async () => {
    const gl = await seeded();
    expect(
      (
        await gl.app.inject({
          method: "POST",
          url: "/api/findings/SR-001:p3/status",
          headers: as("nobody"),
          payload: { status: "INVESTIGATING" },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await gl.app.inject({ method: "PUT", url: "/api/settings/detection", headers: as("nobody"), payload: { minContributionEvents: 2 } }))
        .statusCode,
    ).toBe(401);
  });

  it("the role is taken from the header, so a body field cannot elevate a viewer", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "PUT",
      url: "/api/settings/detection",
      headers: as("demo-carol"),
      payload: { minContributionEvents: 3, role: "approver" },
    });
    expect(res.statusCode).toBe(403);
    const cfg = (await gl.app.inject({ method: "GET", url: "/api/settings", headers: as("demo-alice") })).json();
    expect(cfg.detection.minContributionEvents).toBe(5);
  });

  it("CORS is not enabled: a cross-origin preflight receives no allow-origin header", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "OPTIONS",
      url: "/api/overview",
      headers: { origin: "https://evil.example", "access-control-request-method": "GET", "x-ghostline-user": "demo-alice" },
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("a request body larger than the limit is rejected", async () => {
    const gl = await seeded();
    const big = "x".repeat(200 * 1024);
    const res = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: { ...as("demo-alice"), "content-type": "application/json" },
      payload: JSON.stringify({ findingId: big }),
    });
    expect(res.statusCode).toBe(413);
  });

  it("error responses never include stack traces or file paths", async () => {
    const gl = await seeded();
    const res = await gl.app.inject({
      method: "POST",
      url: "/api/actions",
      headers: as("demo-alice"),
      payload: { findingId: "x", operation: "ADD_EVIDENCE_COMMENT", target: { issueId: "i", issueKey: "A-1", projectKey: "A" } },
    });
    expect(res.body).not.toMatch(/at .*\.(ts|js):\d+|node_modules|\/home\//);
  });
});

describe("demo seed authorization regression", () => {
  // Seeding writes findings, relationships and an audit event. Only approvers may do it, as for reset and mutate.
  it("refuses seeding for viewer, proposer and executor identities and writes nothing", async () => {
    const gl = await start();
    for (const user of ["demo-carol", "demo-alice", "demo-dave"]) {
      const res = await gl.app.inject({ method: "POST", url: "/api/demo/seed", headers: as(user) });
      expect(res.statusCode, user).toBe(403);
      expect(res.json().error, user).toBe("FORBIDDEN");
    }
    const findings = (await gl.app.inject({ method: "GET", url: "/api/findings", headers: as("demo-bob") })).json();
    expect(findings.total).toBe(0);
    const audit = (await gl.app.inject({ method: "GET", url: "/api/audit", headers: as("demo-bob") })).json();
    expect(JSON.stringify(audit.items)).not.toContain("DEMO_SEED");
  });

  it("refuses seeding without any identity", async () => {
    const gl = await start();
    const res = await gl.app.inject({ method: "POST", url: "/api/demo/seed" });
    expect(res.statusCode).toBe(401);
  });

  it("allows an approver to seed the synthetic dataset", async () => {
    const gl = await start();
    const res = await gl.app.inject({ method: "POST", url: "/api/demo/seed", headers: as("demo-bob") });
    expect(res.statusCode).toBe(200);
    const findings = (await gl.app.inject({ method: "GET", url: "/api/findings", headers: as("demo-bob") })).json();
    expect(findings.total).toBeGreaterThan(0);
  });
});
