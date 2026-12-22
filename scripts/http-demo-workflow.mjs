// HTTP demo workflow against a running GHOSTLINE API (development mode, synthetic dataset).
// Usage: node scripts/http-demo-workflow.mjs <phase1|phase2> <baseUrl> <stateFile>
// Run phase1, restart the API on the same GHOSTLINE_DATA_DIR, then run phase2.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const [phase, base, stateFile] = process.argv.slice(2);
const results = [];
let failures = 0;

async function call(method, path, user, body) {
  const headers = { "x-ghostline-user": user };
  const init = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(base + path, init);
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail: detail === "" ? undefined : detail });
  if (!condition) failures++;
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`);
}

async function phase1() {
  const health = await call("GET", "/api/health");
  check("health endpoint reports ok", health.status === 200 && health.json.status === "ok", JSON.stringify(health.json));

  const findings = await call("GET", "/api/findings?limit=100", "demo-carol");
  check("startup seeded the synthetic dataset (12 findings)", findings.json.total === 12, `total=${findings.json.total}`);

  for (const user of ["demo-carol", "demo-alice", "demo-dave"]) {
    const r = await call("POST", "/api/demo/seed", user);
    check(`seed refused for ${user}`, r.status === 403, `status=${r.status}`);
  }

  // Approval path: propose (alice), self-approval refused, viewer refused, approve (bob), execute (dave).
  const approvalFinding = "RG-001:r1";
  const propose = await call("POST", "/api/actions", "demo-alice", {
    findingId: approvalFinding,
    operation: "ADD_EVIDENCE_COMMENT",
    target: { issueId: "r1", issueKey: "REL-1", projectKey: "REL" },
  });
  check(
    "proposal created as PENDING",
    propose.status === 201 && propose.json.action.approvalStatus === "PENDING",
    `status=${propose.status}`,
  );
  const approvalId = propose.json.action.id;

  const selfApprove = await call("POST", `/api/actions/${approvalId}/approve`, "demo-alice");
  check("proposer cannot approve own proposal", selfApprove.status === 403, `status=${selfApprove.status}`);

  const viewerApprove = await call("POST", `/api/actions/${approvalId}/approve`, "demo-carol");
  check("viewer cannot approve", viewerApprove.status === 403, `status=${viewerApprove.status}`);

  const approve = await call("POST", `/api/actions/${approvalId}/approve`, "demo-bob");
  check(
    "approver approves (decision only, no write yet)",
    approve.status === 200 && approve.json.approvalStatus === "APPROVED",
    `status=${approve.status}`,
  );

  const viewerExecute = await call("POST", `/api/actions/${approvalId}/execute`, "demo-carol");
  check("viewer cannot execute", viewerExecute.status === 403, `status=${viewerExecute.status}`);

  const execute = await call("POST", `/api/actions/${approvalId}/execute`, "demo-dave");
  check(
    "executor executes approved action",
    execute.status === 200 && execute.json.approvalStatus === "EXECUTED",
    `status=${execute.status} approval=${execute.json?.approvalStatus}`,
  );

  const again = await call("POST", `/api/actions/${approvalId}/execute`, "demo-dave");
  check(
    "second execution is refused (no duplicate write)",
    again.status >= 400 && again.status < 500,
    `status=${again.status} ${again.json?.error ?? ""}`,
  );

  // Rejection path: propose on a different finding, reject with reason, then execution must be refused.
  const detail = await call("GET", "/api/findings/RG-002:o30", "demo-carol");
  const cited = detail.json.cited[0];
  const proposeReject = await call("POST", "/api/actions", "demo-alice", {
    findingId: "RG-002:o30",
    operation: "ADD_EVIDENCE_COMMENT",
    target: { issueId: cited.id, issueKey: cited.key, projectKey: cited.key.split("-")[0] },
  });
  check("second proposal created", proposeReject.status === 201, `status=${proposeReject.status}`);
  const rejectId = proposeReject.json.action.id;

  const reject = await call("POST", `/api/actions/${rejectId}/reject`, "demo-bob", { reason: "Demo rejection: not needed" });
  check("approver rejects with reason", reject.status === 200 && reject.json.approvalStatus === "REJECTED", `status=${reject.status}`);

  const execRejected = await call("POST", `/api/actions/${rejectId}/execute`, "demo-dave");
  check("rejected action cannot be executed", execRejected.status >= 400 && execRejected.status < 500, `status=${execRejected.status}`);

  // Investigation status control: proposer may change, viewer may not.
  const viewerStatus = await call("POST", "/api/findings/HD-003:r1/status", "demo-carol", { status: "INVESTIGATING" });
  check("viewer cannot change investigation status", viewerStatus.status === 403, `status=${viewerStatus.status}`);
  const aliceStatus = await call("POST", "/api/findings/HD-003:r1/status", "demo-alice", { status: "INVESTIGATING" });
  check("proposer changes investigation status", aliceStatus.status === 200, `status=${aliceStatus.status}`);

  const audit = await call("GET", "/api/audit?limit=500", "demo-carol");
  const operations = [...new Set(audit.json.items.map((e) => e.actionType))].sort();
  const needed = ["PROPOSAL_CREATED", "APPROVED", "EXECUTION_SUCCESS", "REJECTED"];
  const missing = needed.filter((op) => !operations.includes(op));
  check(
    "audit records propose, approve, execute and reject",
    missing.length === 0,
    missing.length ? `missing=${missing.join(",")}` : `ops=${operations.join(",")}`,
  );
  check("audit reports immutable=true", audit.json.immutable === true);

  const state = {
    approvalId,
    rejectId,
    findingsTotal: findings.json.total,
    auditTotal: audit.json.total,
    approvalStatus: (await call("GET", `/api/actions/${approvalId}`, "demo-carol")).json.approvalStatus,
    rejectStatus: (await call("GET", `/api/actions/${rejectId}`, "demo-carol")).json.approvalStatus,
    operations,
  };
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
  console.log(`STATE_SAVED ${stateFile}`);
}

async function phase2() {
  if (!existsSync(stateFile)) throw new Error("phase1 state file missing");
  const saved = JSON.parse(readFileSync(stateFile, "utf8"));

  const health = await call("GET", "/api/health");
  check("after restart: health endpoint reports ok", health.status === 200 && health.json.status === "ok");

  const findings = await call("GET", "/api/findings?limit=100", "demo-carol");
  check(
    "after restart: findings persisted (same total)",
    findings.json.total === saved.findingsTotal,
    `before=${saved.findingsTotal} after=${findings.json.total}`,
  );

  const a = await call("GET", `/api/actions/${saved.approvalId}`, "demo-carol");
  check("after restart: approved action persisted as EXECUTED", a.json.approvalStatus === "EXECUTED", `status=${a.json.approvalStatus}`);
  const r = await call("GET", `/api/actions/${saved.rejectId}`, "demo-carol");
  check("after restart: rejected action persisted as REJECTED", r.json.approvalStatus === "REJECTED", `status=${r.json.approvalStatus}`);

  // Audit must match the pre-restart state before anything new is attempted.
  const auditBefore = await call("GET", "/api/audit?limit=500", "demo-carol");
  check(
    "after restart: audit trail intact (same total, no rewrite)",
    auditBefore.json.total === saved.auditTotal,
    `before=${saved.auditTotal} after=${auditBefore.json.total}`,
  );
  const operations = [...new Set(auditBefore.json.items.map((e) => e.actionType))].sort();
  check("after restart: audit operations unchanged", JSON.stringify(operations) === JSON.stringify(saved.operations));

  // A refused re-execution must be refused and recorded as exactly one new audit event.
  const again = await call("POST", `/api/actions/${saved.approvalId}/execute`, "demo-dave");
  check("after restart: executed action still cannot run again", again.status >= 400 && again.status < 500, `status=${again.status}`);
  const auditAfter = await call("GET", "/api/audit?limit=500", "demo-carol");
  const added = auditAfter.json.total - auditBefore.json.total;
  const newest = auditAfter.json.items[0]?.actionType;
  check(
    "after restart: refused re-execution audited exactly once",
    added === 1 && newest === "EXECUTION_DUPLICATE",
    `added=${added} newest=${newest}`,
  );
}

try {
  if (phase === "phase1") await phase1();
  else if (phase === "phase2") await phase2();
  else throw new Error(`unknown phase ${phase}`);
} catch (e) {
  console.log("ERROR", e.message);
  failures++;
}
console.log(`SUMMARY ${phase}: ${results.length - failures} passed, ${failures} failed, ${results.length} checks`);
process.exit(failures === 0 ? 0 : 1);
