# API

Base path `/api`. Every route except `/api/health` requires the development identity header while
`GHOSTLINE_ENV=development`, and is refused with 401 when the environment is not `development`.

```
x-ghostline-user: demo-alice    # development only; one of the synthetic users below
```

| User         | Role(s)               |
| ------------ | --------------------- |
| `demo-alice` | proposer              |
| `demo-bob`   | approver              |
| `demo-dave`  | executor              |
| `demo-carol` | viewer                |
| `demo-pat`   | proposer and approver |

Errors are JSON: `{ "error": "CODE", "message": "..." }`. Validation errors return `400` with an `issues` array.

| Status | Meaning                                                                                                  |
| ------ | -------------------------------------------------------------------------------------------------------- |
| 400    | Invalid request body or query                                                                            |
| 401    | Missing or unknown identity; development auth disabled                                                   |
| 403    | Identity lacks the required role, or separation of duties applies                                        |
| 404    | Not found in this workspace                                                                              |
| 409    | Duplicate decision                                                                                       |
| 413    | Body larger than 64 KiB                                                                                  |
| 422    | Valid request that the current state refuses (for example, an invalid transition or a blocked execution) |
| 500    | Unexpected error (generic message; details are not returned)                                             |

## Endpoints

| Method and path                                          | Role needed                 | Purpose                                                         |
| -------------------------------------------------------- | --------------------------- | --------------------------------------------------------------- |
| `GET /api/health`                                        | none                        | Liveness, dataset label                                         |
| `GET /api/session`                                       | any identity                | Current user, roles, dataset                                    |
| `GET /api/overview`                                      | any identity                | Metrics computed from stored findings and actions               |
| `GET /api/findings?detector=&severity=&status=&q=&sort=` | any identity                | Filtered findings                                               |
| `GET /api/findings/:id`                                  | any identity                | Finding with evidence, cited records, related actions           |
| `POST /api/findings/:id/status`                          | proposer or approver        | Investigation status change (state machine enforced)            |
| `GET /api/graph?issueKey=`                               | any identity                | Dependency graph, optionally focused on one issue               |
| `POST /api/actions`                                      | proposer                    | Propose an action (`ADD_EVIDENCE_COMMENT` or `PROPOSE_BLOCKER`) |
| `GET /api/actions?findingId=`                            | any identity                | List proposals                                                  |
| `GET /api/actions/:id`                                   | any identity                | One proposal                                                    |
| `POST /api/actions/:id/approve`                          | approver (not the proposer) | Approve. Records the decision only                              |
| `POST /api/actions/:id/reject`                           | approver                    | Reject with a reason. Terminal                                  |
| `POST /api/actions/:id/execute`                          | executor                    | Revalidate and execute once (synthetic source in the demo)      |
| `GET /api/audit?targetId=&limit=`                        | any identity                | Audit events, newest first, read-only                           |
| `GET /api/settings`                                      | any identity                | Detector configuration and integration status (no secrets)      |
| `PUT /api/settings/detection`                            | approver                    | Validated detector configuration update                         |
| `POST /api/demo/seed`                                    | approver (development only) | Seed the synthetic dataset                                      |
| `POST /api/demo/mutate`                                  | approver (development only) | Change a synthetic issue to simulate a source change            |
| `POST /api/demo/reset`                                   | approver (development only) | Reset the synthetic dataset                                     |

Demo endpoints are unavailable unless `GHOSTLINE_ENV` is `development`. In production the identity check rejects every `/api` request first, so they return 401 (the 404 branch in the demo handlers is not reached).

### Example: propose, approve, execute

```bash
H='x-ghostline-user: demo-alice'; B=http://127.0.0.1:4000
ID=$(curl -s -X POST -H "$H" -H 'content-type: application/json' $B/api/actions \
  -d '{"findingId":"RG-001:r1","operation":"ADD_EVIDENCE_COMMENT","target":{"issueId":"r1","issueKey":"REL-1","projectKey":"REL"}}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).action.id')
curl -s -X POST -H 'x-ghostline-user: demo-bob' $B/api/actions/$ID/approve
curl -s -X POST -H 'x-ghostline-user: demo-dave' $B/api/actions/$ID/execute
```

### Repeatable HTTP demo workflow

`scripts/http-demo-workflow.mjs` runs the propose, approve, execute and reject workflow over HTTP and checks each
status code and audit record. It runs in two phases with an API restart in between:

```bash
GHOSTLINE_ENV=development GHOSTLINE_DATA_DIR=./demo-data PORT=4000 HOST=127.0.0.1 node apps/api/dist/server.js &
node scripts/http-demo-workflow.mjs phase1 http://127.0.0.1:4000 ./demo-state.json
# stop the API, then start it again with the same GHOSTLINE_DATA_DIR
node scripts/http-demo-workflow.mjs phase2 http://127.0.0.1:4000 ./demo-state.json
```

Run it against a fresh data directory. Phase 2 expects the state written by phase 1 and adds one audit event
(the refused re-execution), so it cannot be repeated against the same data without starting again.
