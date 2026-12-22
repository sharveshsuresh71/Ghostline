# Architecture

## Principles

- **The core is pure.** `packages/core` takes a normalized snapshot and returns findings. It does no I/O, and it
  does not know about Jira, Forge, storage or the UI. Every finding comes from a named rule with a version.
- **Evidence is stored, not recomputed.** A finding keeps the exact source excerpt, its location, the source URL and
  the source timestamp. Re-detection is a separate, explicit step.
- **Writes are human-approved and re-checked.** A proposal never writes. Approval never writes. Execution re-fetches the
  evidence, re-runs detection, and refuses if anything changed.
- **One storage contract, several databases.** The repository is written once against a small `SqlClient` interface.
  SQLite (local and self-hosted), PostgreSQL (Docker and self-hosted) and Forge SQL (Atlassian) implement that interface.

## Components

```
                   +----------------------+
  Browser (React) -->  apps/api (Fastify)  |--> packages/actions (proposals, approval, execution)
  (apps/web)       |  dev identity / RBAC  |--> packages/core   (detectors, evidence, graph)
                   +----------+-----------+--> packages/storage (repository, migrations)
                              |                     |
                    SQLite file / PostgreSQL <------+
                              |
                    packages/connectors -> Jira Cloud / Confluence Cloud (REST)
                              ^
  Forge app (apps/forge): resolvers -> same core/storage/connectors; Forge SQL; native Jira transport
```

## Detection pipeline

`runDetection(snapshot, config)`:

1. **Filter.** Records that cannot be verified, are not accessible, or belong to another workspace are removed before any
   detector runs. Detectors never see withheld content, and the output lists only ids and reasons.
2. **Detect.** Four detector families produce candidates. Each candidate names its rule and cites its evidence.
3. **Validate.** The evidence validator rejects candidates with missing, unverifiable, inaccessible, cross-workspace or
   unvalidated evidence.
4. **Classify.** Evidence older than the stale window is marked `NEEDS_RECHECK`.
5. **Deduplicate and sort.** One finding per rule and subject. Output order is deterministic.

## Actions

`propose` → `approve` → `execute`, with `reject` as a terminal alternative.

- `execute` moves `APPROVED → EXECUTING` atomically (compare-and-set), so only one caller can run an action.
- It revalidates: the finding is still active, the target and blocker are readable and not Done, every evidence source is
  readable and unchanged, and (for Jira) fresh detection still produces the finding.
- A write is attempted once. A definite rejection by the source becomes `FAILED`. An unknown outcome becomes `UNKNOWN`,
  is never retried automatically, and is resolved only by `reconcile`, which looks for evidence that the write landed.

## Storage

| Database                  | Used by                                    | Notes                                                                                                  |
| ------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| SQLite (`node:sqlite`)    | Local development, self-hosted single node | Needs Node 22.13+. Append-only audit by triggers.                                                      |
| PostgreSQL 16             | Docker Compose, self-hosted                | Pooled client; one connection per transaction. Append-only audit by trigger. Transactional migrations. |
| Forge SQL (MySQL dialect) | Forge app                                  | **Adapter written, not verified in the Forge runtime.** Transactions are reported non-atomic.          |

Settings (detector configuration) are stored in a JSON file next to the database. They are a separate configuration store,
not part of the migrated schema. Moving them into the database is a documented follow-up.

## Connectors

Jira and Confluence clients speak REST (Jira Cloud v3, Confluence Cloud v2). Reads retry on rate limits, server errors and
timeouts with bounded backoff and `Retry-After`. Writes are never retried by the client. Redirects are refused. The base URL
must be HTTPS (loopback HTTP is allowed for tests only). Denied and missing records both return `null`.

In Forge, the same clients run over `forgeTransport`, which sends requests through `@forge/api` and never forwards an
Authorization header.
