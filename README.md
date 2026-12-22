# GHOSTLINE

GHOSTLINE finds organizational reality gaps that project dashboards miss. It runs four deterministic detectors
(Reality Gap, Hidden Dependency, Knowledge Island, Silent Risk) over Jira and Confluence data, keeps the evidence
for every finding, and lets a human propose, approve, and execute corrective changes with a full audit trail.

> **Status.** This release runs end to end on **synthetic data** with a local API, a browser UI and PostgreSQL.
> It has **not** been connected to a live Atlassian site, and the Forge app has **not** been installed or deployed.
> See [`DEVELOPMENT_STATUS.md`](DEVELOPMENT_STATUS.md) for exactly what is verified and what is not.

## What you can do in five minutes

1. Start the synthetic demo (below).
2. Open the **Command Center** and see real metrics computed from stored findings.
3. Open a **Reality Gap** finding, read its original evidence, and propose a change.
4. As an approver, **approve** the proposal in the confirmation dialog. As an executor, **execute** it in the demo.
5. See the write recorded in the **Audit Timeline**, and see the dependency in the **Reality Map**.

The step-by-step script is in [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md).

## Quick start

| Platform                        | Guide                                                  |
| ------------------------------- | ------------------------------------------------------ |
| Windows (PowerShell, no Docker) | [`docs/WINDOWS_SETUP.md`](docs/WINDOWS_SETUP.md)       |
| Docker Compose (PostgreSQL)     | [`docs/DOCKER.md`](docs/DOCKER.md)                     |
| Atlassian Forge                 | [`docs/FORGE_DEPLOYMENT.md`](docs/FORGE_DEPLOYMENT.md) |

Linux or macOS, from the repository root:

```bash
corepack enable && corepack prepare pnpm@9.15.9 --activate
pnpm install
pnpm -r run build
GHOSTLINE_ENV=development GHOSTLINE_DATA_DIR=./data pnpm --filter @ghostline/api start   # API on 127.0.0.1:4000
pnpm --filter @ghostline/web preview                                                  # UI on 127.0.0.1:5173
```

Open <http://127.0.0.1:5173>. Choose a development identity in the top-right control.

## Repository layout

| Path                  | Contents                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `packages/core`       | Models, deterministic detectors, evidence validation, graph and impact analysis. No I/O.  |
| `packages/storage`    | Storage contract; SQLite, PostgreSQL and Forge SQL implementations; versioned migrations. |
| `packages/actions`    | Proposals, approval, revalidated execution, idempotency, reconciliation, audit.           |
| `packages/connectors` | Jira Cloud and Confluence Cloud REST clients, retries, fresh detection, Forge transport.  |
| `apps/api`            | Fastify API (the only backend the UI calls).                                              |
| `apps/web`            | React UI with Cytoscape reality map and Playwright browser tests.                         |
| `apps/forge`          | Forge app: manifest, Jira project page (Custom UI), resolvers.                            |
| `docs/`               | Architecture, security, API, setup and deployment documentation.                          |

## Testing

```bash
pnpm run lint          # ESLint across the repository
pnpm run format        # Prettier check
pnpm run typecheck     # TypeScript for every package and app
pnpm run build         # production builds
pnpm run test          # unit and integration tests (no browser, no PostgreSQL required)
GHOSTLINE_TEST_PG_URL=postgres://... pnpm --filter @ghostline/storage test   # adds the PostgreSQL suite
pnpm --filter @ghostline/web run e2e                                         # browser suite (needs a built API and web)
```

The exact results of the last full run are recorded in [`DEVELOPMENT_STATUS.md`](DEVELOPMENT_STATUS.md).

## Licence

Apache License 2.0. See [`LICENSE`](LICENSE).


## Web sign-in (production)

Set `VITE_AUTH_MODE=oidc`, `VITE_OIDC_ISSUER`, `VITE_OIDC_CLIENT_ID` and `VITE_API_BASE_URL` in the web build environment. See `apps/web/.env.production.example`. Register `<web-origin>/auth/callback` as an allowed redirect URI at the identity provider. The development identity header is refused in production builds.
