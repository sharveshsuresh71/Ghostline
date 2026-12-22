# GHOSTLINE Development Status

Last updated: 2026-12-21. Only results listed here were actually executed.

| Phase | Name                                     | Status      | Notes                                                                                                                                                                                                                                 |
| ----- | ---------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Monorepo and shared types                | PARTIAL     | pnpm workspace; `@ghostline/core` with strict Zod models. `apps/`, `connectors/`, `storage/`, `ai/` not created.                                                                                                                      |
| 2     | Core evidence model and rule engine      | DONE (core) | Deterministic pipeline (filter -> detect -> validate -> staleness -> dedupe -> sort), evidence validator, status state machine, versioned rule registry.                                                                              |
| 3     | Reality Gap detector (RG-001..003)       | DONE (core) | Implemented and tested: positive, negative, inaccessible, stale and optional-label cases. Approval status is never assumed.                                                                                                           |
| 4     | Hidden Dependency detector (HD-001..003) | DONE (core) | Explicit BLOCKS/DEPENDS_ON only. Text mentions produce HD-002 only when the key is unresolved. Restricted keys are not disclosed.                                                                                                     |
| 5     | Graph traversal and impact analysis      | DONE (core) | Add/remove nodes and edges, direction rules, BFS upstream/downstream with shortest paths, iterative Tarjan cycle detection, explainable impact score (not a probability).                                                             |
| 6     | Synthetic fixtures and tests             | PARTIAL     | Seeded scenarios in `tests/` cover all 12 mandatory scenarios from the spec. No standalone demo workspace package yet.                                                                                                                |
| 7     | React Command Center                     | NOT STARTED |                                                                                                                                                                                                                                       |
| 8     | Jira connector                           | NOT STARTED | Will use a mock HTTP layer until a real site is connected.                                                                                                                                                                            |
| 9     | Confluence connector                     | NOT STARTED |                                                                                                                                                                                                                                       |
| 10    | Knowledge Island and Silent Risk         | DONE (core) | KI-001..003 and SR-001..003 implemented with negative tests (negation, resolved context, limited data, non-retrieved assignee, tracked-risk suppression, de-duplication). KI-001 is inactive unless criticalComponents is configured. |
| 11    | SQLite and Forge SQL storage             | NOT STARTED |                                                                                                                                                                                                                                       |
| 12    | Approval and Jira action handlers        | NOT STARTED |                                                                                                                                                                                                                                       |
| 13    | Forge Custom UI and installation         | NOT STARTED | Forge CLI not installed here. Nothing deployed.                                                                                                                                                                                       |
| 14    | Security, integration and E2E tests      | NOT STARTED |                                                                                                                                                                                                                                       |
| 15    | Optional Rovo and MCP                    | NOT STARTED | Deferred per priority order.                                                                                                                                                                                                          |
| 16    | Documentation, deployment and demo       | NOT STARTED |                                                                                                                                                                                                                                       |

## Acceptance gate (detection engine)

Passed. Seeded positive scenarios are flagged and negative scenarios produce no finding:

- Scenario 1 (release Ready + open security review): RG-001 flagged. Scenario 2 (review Done): not flagged.
- Scenario 3 (cross-project unfinished dependency): HD-001 flagged. Scenario 4 (completed dependency): not flagged.
- Stale evidence: NEEDS_RECHECK. Inaccessible evidence: withheld, no finding, no content in output.
- Scenario 7 (linked blocker, no duplicate): covered by deduplication and link-based detection.
- Scenario 8 (negated risk phrase): not implemented; Silent Risk detector is Phase 10.

Mandatory scenarios 5, 6, 9 (Knowledge Island, Silent Risk) and 10, 11 (actions) are not yet implemented. Scenario 12 (unauthorized source) is covered by the pipeline tests.

## Test results (run 2026-12-21, after Knowledge Island and Silent Risk)

- `pnpm run typecheck`: passed. `pnpm test`: 11 files, 107 tests, all passed (71 prior + 36 new). Prior tests preserved without edits to their assertions.

## Earlier test results

- `pnpm run typecheck` (src + tests): passed.
- `pnpm test`: 9 files, 71 tests, all passed (about 3.7 s).
- `pnpm run build`: passed, emits `dist/` including `graph/`.
- Not run: lint (no linter configured), Forge lint, Playwright, Docker, GitHub Actions.

## Issues found and fixed during this milestone

- Traversal built a full path array for every reached node, which was O(n^2) on long chains. A 20,000-node test ran for 207 s and crashed the worker. Paths are now computed lazily from parent pointers. The same test runs in under 0.3 s.
- An impact test expected 100 for a fixture with no releases. The correct score is 80. The expectation was corrected and the reasoning is documented in the test.

## Live integration

Not tested. No Atlassian site has been connected and no Forge deployment has been performed.

## Refinement pass (2026-12-21)

Completed in the core package:

1. Knowledge Island thresholds, sample sizes and critical components are configurable. Invalid values are rejected with every problem listed (validateDetectionConfig). Tested.
2. Assignee integrity: undefined (not retrieved) and empty string are never treated as unassigned. Only null is. Unverifiable records produce no KI-003. Tested.
3. Silent Risk evidence: each excerpt is an exact substring of the source field, with field name and start/end offsets. Source timestamp and URL are preserved. Excerpts over 2000 characters are cut and marked truncated. Tested.
4. Consistent lifecycle: all four detector families go through the same pipeline. A cross-detector invariant test checks workspace, status, evidence uniqueness and visibility.

Test results: typecheck passed. Tests: 11 files, 116 passing (107 prior + 9 new).
One existing assertion was changed deliberately: the Silent Risk de-duplication test expected one evidence item per source record. It now expects one item per exact sentence location, which is the refined requirement. The rule and finding count are unchanged.

## Not started

- Milestone A (persistence): shared storage interface, SQLite, Forge SQL adapter, migrations, restart tests. NOT STARTED.
- Milestone B (approval and actions): proposals, approval, revalidation, idempotency, audit, zero-write rejection tests. NOT STARTED.
- Milestone C (real connectors): Jira Cloud and Confluence REST connectors with mock HTTP tests. NOT STARTED.
- Milestone D (application): React Command Center, Cytoscape graph, demo mode. NOT STARTED.
- Forge packaging, lint, CI and Playwright: NOT STARTED.

Live Atlassian integration: not tested. No credentials were provided or used.

## Milestone A: persistence (2026-12-21)

Package: packages/storage (@ghostline/storage). Core remains independent: storage depends on core, never the reverse.

Status by requirement:

1. Storage interface: DONE. StorageRepository in src/interface.ts. Every operation takes a workspace scope.
2. SQLite for local and self-hosted use: DONE. node:sqlite (requires Node.js 22.13 or later; node:sqlite is marked experimental in Node and prints an ExperimentalWarning). Writes are serialized through one queue. Transactions use BEGIN IMMEDIATE.
3. Forge SQL storage: PARTIAL. Adapter (createForgeSqlClient) and MySQL-dialect migrations are implemented and unit-tested with a fake executor only. NOT verified against the Forge SQL runtime. Forge SQL transactions are reported as non-atomic (atomicTransactions = false). The @forge/sql wiring belongs to the Forge app and is not built.
4. Versioned migrations: DONE for SQLite (v1 schema, schema_migrations table, per-migration transactions, rollback on failure, refusal of a newer schema). MySQL DDL is provided and checked for syntax patterns only.
5. Workspace and installation isolation: DONE in the repository layer. Every read and write is filtered by workspace_id. Cross-workspace writes are refused. One installation maps to one workspace. Shared idempotency keys do not collide across workspaces. Limitation: database-level row security is not used, so isolation depends on the repository code path.
6. Persist findings, evidence, relationships, action proposals and audit events: DONE for SQLite.
7. Create, read, update, delete, isolation and restart tests: DONE (see results below).
8. Migration behavior and error handling tests: DONE.
9. Exact evidence offsets, timestamps and URLs survive storage: DONE for SQLite. Tested with CRLF, Unicode, tabs, trailing spaces, truncation flag, millisecond timestamps and source URL, across a close and reopen.

Audit history is append-only in SQLite: UPDATE and DELETE triggers abort (tested with raw SQL). On Forge SQL the append-only rule is enforced by the repository API only, because Forge SQL trigger support was not verified.

Test results (2026-12-21):

- @ghostline/storage: 3 files, 36 tests, all passed. Typecheck passed.
- @ghostline/core regression: 116 tests, all passed. Unchanged.

Not started: Milestone B (approval and safe Jira actions), Milestone C (Jira and Confluence connectors), Milestone D (React Command Center and graph), Forge app packaging, lint, CI, Playwright. No ZIP delivered yet.

Live Atlassian and Forge SQL functionality: not tested.

## Milestone B: approval and safe action execution (2026-12-21)

Package: packages/actions (@ghostline/actions). Jira is reached only through the JiraWriter and SourceReader interfaces. The test fake (tests/fakes.ts) implements them in memory. No real Jira connector exists yet.

Requirement status:

1. Proposals: DONE. Created only from active findings (OPEN, INVESTIGATING, CONFIRMED). NEEDS_RECHECK, DISMISSED and RESOLVED are refused and audited. The target and any blocker must be cited by the finding's evidence. Each proposal stores the exact operation, finding and evidence references, creation time and expiry (72 hours by default). The idempotency key is derived from operation identity, so re-proposing returns the existing action.
2. Approval: DONE. Requires an authenticated, non-blank actor who holds the approver role in that workspace. The proposer cannot approve their own proposal (separation of duties, on by default). Rejected, expired and duplicate approvals are refused and audited. Approval never writes to Jira.
3. Execution: DONE with limits. Atomic claim APPROVED to EXECUTING (compare-and-set), then revalidation: finding still active, target and blocker readable and not Done, every evidence source readable and unchanged since the proposal. Any failure leaves zero writes. Timeouts become UNKNOWN and are never retried automatically. reconcile() checks whether the write applied. recoverInterrupted() moves actions stuck in EXECUTING to UNKNOWN after a crash.
4. Audit: DONE for SQLite. Records proposal, denial, rejection, approval, duplicate and invalid-state attempts, execution attempt, success, failure, blocked, unknown, interrupted and reconciled. Survives restart (tested). Append-only as in Milestone A.
5. Tests: DONE (see below).

Test results (2026-12-21):

- @ghostline/actions: 1 file, 33 tests, all passed. Typecheck passed.
- @ghostline/storage regression: 36 tests, all passed.
- @ghostline/core regression: 116 tests, all passed.
- Total: 185 tests.

Defects found and fixed during this milestone:

- The comment body and the write marker were different values, so reconciliation could never have found the comment. The idempotency key is now derived from operation identity only, and the marker embedded in the body is the same value.
- A crash between the claim and the recorded outcome left actions stuck in EXECUTING. Added recoverInterrupted().

Known limitations (must be addressed by Milestone C or later):

- PROPOSE_BLOCKER reconciliation: a Jira issue link has no body in which to store the marker. The real connector must determine whether a link exists by checking the endpoint pair. The fake matches by marker, which is not how Jira works.
- Revalidation checks status, target readability, Done state and evidence freshness. It does not re-run the detectors. A finding that stops being detected but keeps its status is not caught.
- Authentication: the actor id is supplied by the caller. Real Forge user identity and session handling are not implemented.
- Forge SQL concurrency: the compare-and-set depends on accurate affectedRows from Forge SQL. Not verified.
- Approval and expiry timestamps are stored in the payload JSON. approvedAt is recorded only in the audit log.

Not started: Milestone C (Jira and Confluence connectors), Milestone D (React Command Center and graph), Forge app, CI, lint, Playwright, source ZIP.

Live Atlassian and Forge functionality: not tested. No credentials used.

## Milestone C: Jira and Confluence connectors (2026-12-21)

Package: packages/connectors (@ghostline/connectors). Uses real HTTP (Node fetch) through a Transport abstraction. Tests run against local fake HTTP servers on 127.0.0.1 (tests/fake-sites.ts). No live Atlassian site has been contacted.

Implemented:

- HTTP client: error taxonomy (AUTH, FORBIDDEN, NOT_FOUND, BAD_REQUEST, RATE_LIMITED, SERVER, TIMEOUT, NETWORK, MALFORMED). Retries apply to reads only, with bounded backoff and Retry-After honored. Writes are never retried. Redirects are refused. Base URL must be https (loopback http allowed for tests). Cross-origin paths are refused. Error messages carry only the category, never keys, summaries or bodies.
- Jira client (REST v3): project listing (startAt pagination), issue retrieval (null for both missing and forbidden), JQL search (nextPageToken pagination, repeat-token guard), comment listing (startAt pagination, ADF flattened to text), comment creation, Blocks link creation. Unknown status categories are refused rather than guessed.
- Field semantics: absent assignee is undefined (unknown), null is unassigned. Absent links is undefined, and the writer refuses to create a link without a verified link list.
- Jira writer (implements JiraWriter): reads live state first. Verifies endpoint id and key match the approved identities. Returns the existing reference when the identical link or comment already exists. Refuses a reverse link (cycle). Reconciles comments by searching for the idempotency marker. Pre-write read failures map to the same definite/unknown classification as writes.
- Jira source reader (implements SourceReader): permission-aware; missing and forbidden are both null. Supports issue evidence only.
- Confluence client (REST v2): page retrieval with status and version, labels (cursor pagination, null when forbidden), edit history (null when forbidden, page still returned), space page listing (a forbidden call fails rather than returning a partial list). Pagination links are followed only under /wiki/api/v2/.
- Forge identity adapter: actor taken only from the invocation context's accountId, validated. Request bodies are never consulted. Implemented against the documented context shape; not verified in the Forge runtime.
- Action service: optional redetect hook, called immediately before any write. Returning stillActive=false blocks the write with FINDING_NOT_ACTIVE. The hook is wired to a function in tests only; no real detector re-run against live Jira data exists yet.

Integration evidence (fake HTTP servers):

- Pagination: projects, JQL search tokens, comments.
- 401 not retried; 403 and 404 return null with no detail leaked.
- 429 with Retry-After retried on reads; persistent 429 gives up; 429 on writes not retried and marked definitely-not-applied.
- 5xx retried on reads, then SERVER.
- Timeout retried on reads; timeout on a write is an unknown outcome, never retried.
- Malformed JSON and wrong shapes classified MALFORMED.
- End-to-end through real storage and the action service: one comment write with the approved marker; an applied-but-lost comment write reconciles to EXECUTED without a second POST; a 400 rejection is FAILED with no retry; a restricted target blocks before any POST.
- Blocker links: exactly one Blocks link created with the correct direction; an existing identical link is not duplicated; a reverse link is refused; a changed endpoint id is refused; a Done blocker is refused.
- Evidence changed or made inaccessible in Jira blocks execution with zero writes, without revealing which.
- Redetect hook blocks a write when fresh detection disagrees.

Limitations and honesty notes:

- Jira endpoint semantics (outwardIssue = blocker for the Blocks link type, the JQL search endpoint path and nextPageToken shape) follow the documented REST v3 API as understood here. They are NOT verified against a live site.
- Confluence page status is not an approval status. DocumentRecord.status therefore stays undefined and RG-003 does not fire from Confluence data yet.
- Comment evidence revalidation is not implemented; comment evidence blocks execution by design.
- The fake sites exercise the code paths, but Atlassian's real responses may differ in detail.
- Forge: the Forge runtime does not allow raw fetch from app code; requests must go through Forge's sanctioned API (for example @forge/api routes). The Transport abstraction is designed to allow that, but no Forge transport has been written or tested.

Test results (2026-12-21):

- @ghostline/core: 116 passed.
- @ghostline/storage: 36 passed.
- @ghostline/actions: 33 passed.
- @ghostline/connectors: 51 passed.
- Total: 236 tests. Typecheck passed for all four packages.

Not started: React Command Center, Cytoscape graph, Forge app packaging and manifest, lint configuration, CI workflow, Playwright E2E, final documentation, source ZIP. The application is not yet runnable as a complete product. No ZIP has been produced.

Live Atlassian and Forge functionality: NOT tested. No credentials or sites were used.

## Safety pass: fresh detection, Forge transport, Confluence approval signal (2026-12-21)

Verified by tests (fake HTTP sites, real storage and action service):

- Fresh detection before every write: the hook refetches cited Jira records through the acting permissions, rebuilds a snapshot (issues, children via JQL parent filter, link endpoints, comments), reruns runDetection, and allows the write only if the same finding id is produced again with status OPEN. Any error blocks the write. Tested.
- Blocked when: review completed without a timestamp change; release left its ready status; review's parent cleared; evidence changed (staleness check still blocks); a cited record became inaccessible (message does not name it); a cited record disappeared; Jira unreachable during re-detection (action ends FAILED, not stuck EXECUTING); rule not re-detectable (KI-\*, RG-003); foreign workspace; unknown finding. Tested.
- Snapshot normalization: a Jira Blocks link becomes a BLOCKS edge with the blocker as source; invisible records are excluded; descriptions are not invented. Tested.
- Forge-native transport: routes through a supplied platform request function with relative paths, drops any Authorization header, maps status, headers and body, reports platform failures as NETWORK without the underlying message. Verified only against a stand-in function. NOT verified in the Forge runtime.
- Confluence approval signal: lifecycle page status is never used as approval. Approval is only the configured label (mode LABEL). Unknown when labels are not permitted. Tested.

Results (2026-12-21): core 116, storage 36, actions 33, connectors 74 (was 51). Total 259. All typecheck clean.

Known gaps in the re-detection (all fail closed, i.e. block the write):

- Issue descriptions are not fetched, so SR findings that depend only on description text will not reproduce.
- Comment evidence is not mapped back to its issue, so comment-only findings will not reproduce unless an issue is also cited.
- Activity history (KI-\*) and linked Confluence documents (RG-003) are not rebuilt.
- Restricted-key lists are not known to the hook, so an HD-002 reference to an inaccessible issue may be treated as unresolved.

Confluence data model verified only against the documented REST v2 shape and the fake site. The approval label name must be configured and confirmed by the site administrator.

NOT started in this pass: React Command Center, Cytoscape graph, Forge manifest and app modules, Forge SQL integration, ESLint, CI workflow, Playwright tests, setup and deployment documentation, demo script, source ZIP.
Live Atlassian and Forge functionality: NOT tested. No credentials or sites used.

## Delivery status (2026-12-21)

ZIP produced: ghostline-partial.zip, containing source, tests, README and this status file. It excludes node_modules and dist.
This ZIP is the backend only. It is NOT the complete application.

NOT built: React Command Center (all screens), Cytoscape graph, local API server, synthetic demo mode, Forge manifest and app modules, Forge SQL wiring, ESLint, GitHub Actions CI, Playwright tests, setup/Forge deployment docs, five-minute demo script.
Live Atlassian and Forge verification: NOT performed.

## Local API checkpoint (2026-12-22)

Built: apps/api (@ghostline/api), a Fastify 5 API wired to the core, storage, actions and connectors packages.

- Identity: development-only header (x-ghostline-user) for five synthetic users with fixed roles. Checked on every /api route by a root-level hook. production mode disables it entirely (verified by test). NOT a production authentication mechanism.
- Endpoints: health, session, overview (computed from stored findings and actions), findings (filters: detector, severity, status, search, sort), finding detail with evidence and cited records, graph (with focus), actions (propose, list, get, approve, reject, execute), audit (read-only), settings (read, validated update), demo seed/mutate/reset (disabled in production).
- Validation: zod schemas, strict bodies, 400 with field detail; ActionError and StorageError mapped to HTTP codes; unexpected errors return a generic 500.
- Synthetic dataset: fictional organization (4 projects, release with incomplete security review, cross-project chain REL-1 <- OPS-8 <- PAY-3, knowledge concentration on auth components, silent-risk phrases, a Done issue linked to an unapproved document, a Done parent with an open child, an unassigned critical issue). Every response that uses it is labelled dataset: SYNTHETIC.
- Execution in this API uses a synthetic source (in-memory state persisted to a JSON file). Re-detection reruns the detector on that synthetic snapshot. It does NOT call Jira.

API test results (2026-12-22): 20 passed, including: all four detector families present; each of the 11 seeded rules present; exact evidence excerpt and location returned; approve-and-execute produces exactly one synthetic write; rejection produces none; a source change blocks execution and is audited; unauthenticated, viewer, self-approval and production-mode requests are refused; invalid bodies and unknown fields are rejected; findings, actions, audit, synthetic state and settings survive a restart.

Defect found by these tests and fixed: the identity hook was registered on a child scope, so routes were not protected and every request was treated as anonymous. It now runs on the root instance.

Regression (2026-12-22): core 116, storage 36, actions 33, connectors 74, api 20. Total 279.

Not built yet: React frontend (all eight screens), Cytoscape reality map, Forge manifest and app, Forge SQL wiring, ESLint, GitHub Actions, Playwright, Docker, Windows setup and Forge deployment docs, demo script, production frontend build.
Live Atlassian and Forge verification: NOT performed.

## Release work: Step 1 of 10 (2026-12-22)

Done and verified:

- apps/web scaffold: Vite 5, React 18, TypeScript, Tailwind 3, React Router 6, Zod 3.
- Layout with a synthetic-data banner, a development identity selector (development only), and navigation to all eight screens.
- Command Center: loads /api/overview, validates it with Zod, and shows metrics, findings by severity and detector, the highest-severity findings, and action and audit counts. Loading, empty and error states exist. Unauthorized responses show a specific message.
- Verification: `pnpm run build` in apps/web passes (typecheck and production build). The live overview response from the built API, after seeding the synthetic demo, validated against the web app's schema. Seed result: 12 findings (REALITY_GAP 3, HIDDEN_DEPENDENCY 4, KNOWLEDGE_ISLAND 2, SILENT_RISK 3).

Not done: Findings Explorer, Finding Investigation, Reality Map (Cytoscape), Action Approvals, Audit Timeline, Integration Settings, Detector Configuration. These routes currently show an explicit "not implemented" notice. Remaining release steps 2 to 10: ESLint, Playwright, GitHub Actions, PostgreSQL storage adapter, Forge application, Docker, security review, final documentation and ZIP.
Browser-level tests: NOT run. Live Atlassian and Forge verification: NOT performed.

## Release work: Steps 1-2 progress (2026-12-22)

Done and verified in this step:

- Findings Explorer (/findings): search, detector, severity, status and sort filters held in the URL, client-side pagination of the API result (10 per page), and links to investigation. Loading, empty and error states.
- Finding Investigation (/findings/:id): rule id and version, explanation, detection and last-verified times, evidence freshness, every evidence item with excerpt, location offsets, source URL, source timestamp and capture time, cited records with key and status, related actions, and investigation status controls.
- New API route POST /api/findings/:id/status: transitions follow the core state machine, invalid moves return 422, unknown values return 400, and every change is audited (FINDING_STATUS_CHANGED). Three tests added and passing.

Verification:

- API tests: 23 passed (20 earlier + 3 new). API typecheck and build pass.
- Web build (typecheck and production bundle) passes.
- Live check: with the built API seeded (12 findings), the web app's Zod schemas for the finding list (12 items) and finding detail (3 evidence items) validate the real responses. The status route was exercised against the live server.

Not verified: no browser test has run yet. Dependency or impact information is not shown on the investigation page, because no API endpoint exposes impact analysis yet.

Still to build: Reality Map (Cytoscape), Action Approvals, Audit Timeline, Integration Settings, Detector Configuration, the security review, ESLint, Playwright, GitHub Actions, the PostgreSQL adapter, Docker, the Forge application, documentation and the final ZIP. The Reality Map, Approvals and Audit screens still display the "not implemented" notice.

## Milestone: Reality Map (2026-12-22)

Built: /map renders an interactive Cytoscape graph from the real /api/graph endpoint, validated with a Zod schema.

- Node colour by status category, release nodes drawn as rounded rectangles, issues with findings outlined in amber.
- Click a node for details: status, project, priority, number of upstream and downstream issues, and links to each finding's investigation.
- Upstream ("must finish first") and downstream ("blocked by it") highlighting. Traversal runs on the edges returned by the API. Highlighted nodes and edges stay visible and the rest dims.
- Filters: key search, project, traversal mode, and "only issues with findings". Node count and edge count are shown.
- Focus mode: /map?issue=KEY loads /api/graph?issueKey=KEY and shows the connected neighbourhood.
- Zoom and fit controls. Loading, empty, error and no-match states.

Verification:

- apps/web unit tests (Vitest): 7 passed, covering upstream and downstream traversal, cycles, unknown nodes, non-blocking relation types, and project key derivation.
- apps/web production build passes.
- Live API: /api/graph full (13 nodes, 2 edges) and focused on OPS-8 (3 nodes, 2 edges) both validate against the frontend schema.

NOT verified: the Cytoscape canvas has not been rendered in a real browser. Pan, zoom, click and highlight behaviour are unverified until the Playwright tests run. No Playwright browser test exists yet.

Still to build: Action Approvals, Audit Timeline, Integration Settings, Detector Configuration, the security review, ESLint, Playwright, GitHub Actions, the PostgreSQL adapter, Docker, the Forge application, documentation and the final ZIP.

## Milestone: Action Approvals and Audit Timeline (2026-12-22)

Built:

- Action Approvals (/approvals): actions grouped by status (pending, approved, executing, completed, failed or blocked, unknown outcome, rejected). Each action shows the exact operation, target project and issue, change text or blocker, proposer, creation and expiry times, approver, execution result and a plain-language explanation. Evidence for the proposal loads on demand with source URLs and timestamps.
- Approve and reject use a confirmation dialog. Rejection needs a reason. Execute states that it writes only to the synthetic source. Buttons are disabled while a request is in flight, which blocks duplicate clicks. Server errors are shown with their codes.
- Control visibility follows the viewer's roles and the self-approval rule (tested). The server still enforces every rule; displayed controls are not the security boundary.
- Investigation page: "Propose evidence comment" for each cited Jira issue, creating a proposal through POST /api/actions. Nothing is written by proposing.
- Audit Timeline (/audit): read-only table of stored audit events with filters for text, operation, result and actor, sorted newest or oldest, and links to the finding and action references.

Verification:

- apps/web unit tests: 20 passed (including 13 new tests for control visibility, result explanations, grouping, audit sorting and filters). Earlier tests and the Reality Map tests are included in this count.
- Web production build passes.
- Live run against the built API: seed, propose, approve by an approver, execute by an executor. The action reached EXECUTED. The action, audit and session responses validated against the frontend schemas (audit: 6 events, immutable=true).
- Two defects in my own new code were found by tests and fixed: the audit sort direction was inverted, and the unknown-outcome message did not state that the write was not retried.

Not verified: no browser test has run yet, so the approval dialog, button states and table rendering are unverified in a real browser.

Remaining: Integration Settings, Detector Configuration, the security review, ESLint, Playwright, GitHub Actions, the PostgreSQL adapter, Docker Compose, the Forge application, documentation, Windows setup and the final ZIP.

## Milestone: Integration Settings and Detector Configuration (2026-12-22)

Built:

- Integration Settings (/settings): Jira and Confluence rows show three separate flags: configured, connected and verified. In this build, connected and verified are always "no" and configured comes from the API. No credential is returned or displayed. Synthetic demo state and the steps to connect a real site are documented on the page.
- Detector Configuration (/detectors): controls for the activity window, stale threshold, chain depth, concentration threshold, minimum contribution events, minimum document edits and contributors, critical components, ready release statuses, review, optional-child and document labels, approved document statuses, and tracked risk labels. Save is disabled while the form is invalid. Server errors are displayed with their codes.
- Client-side validation mirrors the server rules. The API remains the authority.

Verification:

- apps/web unit tests: 26 passed (6 new validation and conversion tests for detector configuration).
- apps/web production build passes.
- Live API: GET /api/settings returns the configuration and integration status with no credential fields. PUT with an out-of-range threshold returns 400. PUT with an unknown key returns 400. PUT with a valid value returns 200. PUT without an identity returns 401.

Not verified: no browser has rendered either screen. Settings are persisted to a local JSON file, which is not the same as a database-backed configuration store.

Remaining: the security audit and fixes, ESLint and formatting, GitHub Actions, Playwright browser tests for all eight screens, PostgreSQL adapter and migrations, Docker Compose, the Forge application and manifest validation, documentation, Windows setup, the demo script and the final ZIP.

## Milestone: browser end-to-end suite (Playwright, 2026-12-22)

Verified in a real browser (Chromium 131 from the npm-hosted build, via PLAYWRIGHT_CHROMIUM_PATH; Playwright 1.49.1). Run with `pnpm run e2e` from apps/web, after building the API (apps/api) and web (apps/web).
Result: 11 of 11 passed.

- Command Center: real metrics, synthetic banner.
- Findings Explorer: detector filter, search, empty state.
- Complete workflow: finding, investigation, proposal, approval through the confirmation dialog, execution, audit record.
- Rejection: reason required, Confirm disabled until given, REJECTED audit entry, no additional execution.
- Reality Map: canvas rendering (node count), keyboard node selection, upstream highlight count.
- Audit: result filter and time sort.
- Settings: configured, connected and verified shown separately.
- Detector configuration: local validation blocks save; valid save reaches the API.
- Unauthorized: viewer sees the refusal reason and no approve control; unknown identity shows the not-authorized state.
- Viewer cannot change investigation status; UI shows the refusal.
- No unsafe (javascript:) link rendered from source data.

Defects found by the browser suite and fixed:

- apiSend sent a JSON content type with an empty body for approve and execute, which the API rejects (400). Now the content type is set only when there is a body.
- Test-side fixes (not app defects): identity initialisation overrode switches on every navigation; a navigation raced the identity reload; two test expectations assumed the wrong graph semantics or relied on state left by earlier tests.

Not verified: CI execution (GitHub Actions not yet configured), other browsers.

---

# FINAL RELEASE STATUS (packaging pass)

This section supersedes earlier "not started" notes. It records the latest verified results. Items marked UNVERIFIED have not been run.

## Test counts (reconciled; no double counting)

| Suite                                            | Location                                                                      | Count | Needs                       | Last result                                |
| ------------------------------------------------ | ----------------------------------------------------------------------------- | ----- | --------------------------- | ------------------------------------------ |
| Core engine (SQLite-free, pure)                  | packages/core                                                                 | 116   | nothing                     | 116 passed                                 |
| Storage, SQLite baseline                         | packages/storage (existing repository, migrations, isolation, audit)          | 36    | nothing                     | 36 passed                                  |
| Storage, PostgreSQL-specific, no database needed | packages/storage/tests/postgres.test.ts (placeholder conversion, DDL present) | 3     | nothing                     | 3 passed                                   |
| Storage, PostgreSQL-specific, database required  | packages/storage/tests/postgres.test.ts                                       | 10    | GHOSTLINE_TEST_PG_URL       | 10 passed against PostgreSQL 16.16         |
| Actions                                          | packages/actions                                                              | 33    | nothing                     | 33 passed                                  |
| Connectors (fake HTTP sites)                     | packages/connectors                                                           | 74    | nothing                     | 74 passed                                  |
| API, SQLite baseline                             | apps/api/tests/api.test.ts                                                    | 32    | nothing                     | 32 passed                                  |
| API, PostgreSQL end-to-end with restart          | apps/api/tests/postgres-api.test.ts                                           | 1     | GHOSTLINE_TEST_PG_URL       | 1 passed against PostgreSQL 16.16          |
| Web unit tests                                   | apps/web/tests                                                                | 30    | nothing                     | 30 passed                                  |
| Forge resolver logic                             | apps/forge/tests                                                              | 8     | nothing                     | 8 passed (SQLite and fake Jira, not Forge) |
| Browser end-to-end (Playwright)                  | apps/web/e2e                                                                  | 11    | built API and web, Chromium | 11 passed                                  |

Totals:

- Default run (no PostgreSQL URL, no browser): 332 passed. This is the SQLite baseline.
- With GHOSTLINE_TEST_PG_URL set: 343 passed (332 + 10 PostgreSQL storage + 1 PostgreSQL API). The 3 no-database PostgreSQL unit tests are already in the 332.
- Browser: 11 passed, reported separately. Not included in the 332 or 343.

Skipped in the default run: 10 PostgreSQL storage tests and 1 PostgreSQL API test. They are skipped, not passed, unless the URL is set.

## Verification by category

| Area                                                                         | Status                                                                                                     | Evidence                                           |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Core detectors, evidence, graph                                              | VERIFIED                                                                                                   | 116 unit tests                                     |
| Storage on SQLite (CRUD, isolation, restart, audit triggers, migrations)     | VERIFIED                                                                                                   | 36 tests                                           |
| Storage on PostgreSQL 16.16 (local server installed from the Ubuntu archive) | VERIFIED                                                                                                   | 10 database tests + 1 API restart test             |
| Playwright in a real browser                                                 | VERIFIED for Chromium 131 (npm-hosted build; Playwright's own browser download was blocked by the network) | 11 of 11                                           |
| Lint (ESLint, TypeScript rules) and formatting (Prettier)                    | VERIFIED locally                                                                                           | both pass across the repository                    |
| Typecheck and production builds for every package and app                    | VERIFIED locally                                                                                           | all pass                                           |
| GitHub Actions workflow (.github/workflows/ci.yml)                           | UNVERIFIED: written; never executed on GitHub                                                              | none                                               |
| Docker images and Compose stack                                              | UNVERIFIED: no container engine in the build environment                                                   | Compose file parses; PostgreSQL port not published |
| Forge app: manifest structure                                                | VERIFIED by a local structural script only, which is NOT forge lint                                        | 8 checks                                           |
| Forge app: `forge lint`                                                      | UNVERIFIED: requires an Atlassian login; reported NOT_LOGGED_IN                                            | none                                               |
| Forge app: deploy and install                                                | UNVERIFIED: not performed                                                                                  | none                                               |
| Forge app: Forge SQL and native transport                                    | UNVERIFIED in the Forge runtime                                                                            | fake executor and fake Jira only                   |
| Windows PowerShell setup                                                     | UNVERIFIED: documented, not run on Windows                                                                 | none                                               |
| Live Atlassian Jira and Confluence                                           | UNVERIFIED: no live site contacted                                                                         | fake HTTP sites only                               |

## Security posture (see docs/SECURITY.md)

Verified by tests: development identity refused in production; role checks on investigation status, detector settings, synthetic-source changes and reset; separation of duties; rejected actions produce no write; revalidation blocks stale or inaccessible evidence; duplicate execution prevented; workspace isolation in storage and Forge; audit append-only in SQLite and PostgreSQL; no CORS; body limit; redacted errors; safe source URLs.

NOT implemented: production authentication. A deployment must place the API behind a real identity layer before it is exposed.

## Fixes made during packaging

- `.gitignore` now excludes dependencies, build output, databases, environment files, test reports and archives. It was previously too short to do so.
- Generated artifacts were removed from the source tree (`dist`, the Forge Custom UI build, Playwright reports and results, and the end-to-end database). Run the build commands to regenerate them.

## Known limitations (do not treat as resolved)

1. Production authentication is not implemented.
2. Forge login, `forge lint`, registration, deployment and installation have not been performed. They require the owner's Atlassian account.
3. Docker runtime is not verified. The images and Compose stack have never been built or started.
4. GitHub Actions has not run.
5. Windows runtime is not verified.
6. The Forge app has no approval or execution workflow. It is read-only, apart from running a project scan.
7. Detector settings are persisted in a JSON file, not in the migrated database.

## Final verification of the release tree (2026-12-22)

Root commands, run in the source tree:

- `pnpm run build` (recursive build of every package and app): exit 0. Outputs: packages core, storage, actions, connectors; apps api, web; Forge Custom UI. apps/forge is typechecked with `noEmit`, so it has no compiled dist by design.
- `pnpm run typecheck`: exit 0.
- `pnpm run test`: exit 0. core 116; storage 39 passed, 10 skipped (no PostgreSQL URL); actions 33; connectors 74; api 32 passed, 1 skipped (no PostgreSQL URL); web 30; forge 8.
- `pnpm run lint` (ESLint) and `pnpm run format` (Prettier): exit 0.
- PostgreSQL 16.16 runs (with GHOSTLINE_TEST_PG_URL): storage 49 passed (39 + 10), api 33 passed (32 + 1), both against the same local server.
- Playwright: 11 of 11 passed in the final run (Chromium 131, npm-hosted build).

Defects found by the final packaging pass, now fixed:

1. Root `build`, `typecheck` and `test` scripts passed shell globs (`./packages/*`) to pnpm. The shell expanded them, so the workspace build silently built nothing while reporting success. The scripts now use `pnpm -r run <script>`. CI and the documentation were updated to match.
2. The web app's Vitest run picked up Playwright specs (`e2e/*.spec.ts`), which fails. It now has its own `vitest.config.ts` limited to `tests/`.
3. `.gitignore` did not exclude generated output, databases, environment files or archives. It now does.
4. The release ZIP first omitted `.env.example`, because an exclusion pattern was too broad. The rebuilt archive includes it and excludes real environment files.

Documentation note: the earlier status claim that every root command was verified was based on per-package runs. The root scripts themselves were not verified until this pass.

Remaining limitations (unchanged; none is resolved):

1. Production authentication is not implemented.
2. Forge login, `forge lint`, registration, deployment and installation have not been performed.
3. Docker runtime is not verified.
4. GitHub Actions has not run.
5. Windows runtime is not verified.
6. The Forge app has no approval or execution workflow.
7. Detector settings persist in a JSON file, not the migrated database.

## Authorization and health-check pass (2026-12-22)

Defects found and fixed in this pass:

1. Authorization: `POST /api/demo/seed` had no role check. Any development identity, including the viewer, could write findings, relationships and an audit event. It now requires the approver role, as `reset` and `mutate` already did. Regression tests were written first and failed on the old code (viewer received 200). The API docs table was corrected. Existing tests that seeded as a proposer now seed as an approver; the production-mode test keeps its original identity.
2. Health check: the Dockerfile ran an inline `node -e` expression with nested quoting in shell form, and only checked the HTTP status. The probe now lives in `apps/api/src/health-probe.ts` and `dist/healthcheck.js`. The Dockerfile uses exec form (`CMD ["node", "dist/healthcheck.js"]`) and the probe requires `status: "ok"`. The old inline string did run under `dash` when tested directly, so this was a robustness fix, not a reproduced failure.

New tests: 3 seed-authorization regression tests and 4 health-probe tests.

Verification (run in a clean extraction of the release ZIP):

- `pnpm install --frozen-lockfile`, `pnpm run build`, `pnpm run typecheck`, `pnpm run lint`, `pnpm run format`: all exit 0.
- `pnpm run test` without PostgreSQL: 339 passed, 11 skipped (10 storage, 1 API PostgreSQL tests).
- `pnpm run test` with `GHOSTLINE_TEST_PG_URL` against PostgreSQL 16.16: 350 passed, 0 skipped.
- Playwright (Chromium, pre-installed binary via `PLAYWRIGHT_CHROMIUM_PATH`): 11 of 11 passed.
- HTTP demo workflow (`scripts/http-demo-workflow.mjs`), development mode, fresh data directory: phase 1 19 of 19, restart, phase 2 8 of 8.
- Health: `/api/health` returned `{"status":"ok","dataset":"SYNTHETIC","env":"production"}` in production mode; `dist/healthcheck.js` exited 0 when healthy, 1 when the API was stopped, and 0 again after restart.

Not verified in this pass: Docker image build and container health (no Docker daemon in this environment), Windows, GitHub Actions, Forge (`forge lint`, deploy, install), live Atlassian Jira and Confluence. Production authentication is still not implemented.

## Production-readiness status (candidate)

Verified locally (this environment, Linux, Node 22, PostgreSQL 16.16): build, typecheck, lint, format, unit and integration tests (identity 63, Atlassian 17, PostgreSQL auth 2), Playwright e2e, development HTTP demo with restart, public-demo smoke, fail-closed production start.

| Requirement                                  | Status                                                                                                         |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Production sign-in                           | Verifier implemented and tested locally. Live provider not verified. Web sign-in UI not built.                 |
| Workspace isolation and RBAC                 | Implemented and tested; membership checked per request.                                                        |
| Every API route protected                    | Implemented; route matrix test.                                                                                |
| Atlassian OAuth                              | Implemented and tested against a local fake; live not verified.                                                |
| Token storage, refresh, revocation, callback | Encrypted at rest, rotation, local revocation; live Atlassian not verified. Remote revocation not implemented. |
| CORS, rate limit, session handling           | Implemented and tested.                                                                                        |
| PostgreSQL migrations and persistence        | Versions 1 and 2 tested on local PostgreSQL; restart persistence tested. Production database not verified.     |
| Windows deployment                           | Not verified; no Windows environment.                                                                          |
| Forge tested independently                   | Unit tests (8) pass; lint/deploy need Atlassian login, not performed.                                          |
| Public synthetic demo                        | Implemented; smoke-tested; read-only; no Jira writes.                                                          |

Open work: web sign-in and token handling; live Jira/Confluence reads through stored tokens; remote Atlassian token revocation; Clerk `azp` live check; multi-tenant data ingestion.

## Frontend status correction (2026-12-22, source checkpoint 3)

The earlier "NOT STARTED" and "not implemented" entries above for the frontend are out of date. The current source contains all eight routes (Command Center, Findings, Finding Investigation, Reality Map with Cytoscape.js, Approvals, Audit, Settings, Detectors) wired to the API, and the Playwright suite in `apps/web/e2e` covers them (11 tests, passed in the recorded run). The only placeholder removed in this pass is the catch-all route, which now shows a plain "Page not found" state instead of "not implemented".

Still open (unchanged): production sign-in UI and live provider verification, live Jira/Confluence reads and writes, remote Atlassian token revocation, Docker runtime, Windows, GitHub Actions, Forge lint/deploy, multi-tenant ingestion. See docs/IMPLEMENTATION_REPORT.md.
