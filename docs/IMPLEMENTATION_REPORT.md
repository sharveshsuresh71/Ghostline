# GHOSTLINE implementation report (checkpoint 3)

## What was found in the uploaded source

- The archive already contains the React web app (`apps/web`) with all eight routes wired to API endpoints: Command Center, Findings Explorer, Finding Investigation, Reality Map (Cytoscape.js), Action Approvals, Audit Timeline, Settings (integration status) and Detector Configuration.
- The Playwright suite in `apps/web/e2e` covers sign-in via the development identity, protected routes, the complete finding-to-execution workflow, rejection, graph interaction, audit filtering, detector configuration, unauthorized access and the viewer restriction. The recorded run in `DEVELOPMENT_STATUS.md` reports 11 of 11 passing.
- The stale status table in `DEVELOPMENT_STATUS.md` still listed several screens as "not started"; that was corrected in this pass.

## Changes in this pass

1. The catch-all route no longer renders the "not implemented" notice. It renders a "Page not found" state (`apps/web/src/pages/Placeholder.tsx`, `apps/web/src/App.tsx`).
2. `DEVELOPMENT_STATUS.md` gained a correction section describing the true frontend state.
3. This report was added.

No other source file was changed. The original ZIP was not modified and nothing was pushed or published.

## Not done in this pass (by decision)

- No new build, lint, unit or Playwright run was performed for this checkpoint, at the owner's request for a fast handoff. The last recorded verification is in `DEVELOPMENT_STATUS.md`. Run the commands below before relying on this ZIP.
- Live Atlassian/Jira/Confluence integration and live production sign-in were not implemented or verified. They need real credentials, which were not requested or used.

## Commands to verify

```
pnpm install --frozen-lockfile
pnpm run build
pnpm run typecheck
pnpm run lint
pnpm run test
cd apps/web && pnpm run e2e
```

## Environment variables

See `.env.example` at the repository root. Do not commit real values.

## Deployment

See `docs/DOCKER.md`, `docs/FORGE_DEPLOYMENT.md`, `docs/AUTHENTICATION.md` and `render.yaml`.

## Remaining requirements for live verification

- Identity provider settings and client configuration for production sign-in (`docs/AUTHENTICATION.md`).
- An Atlassian OAuth app and a test Jira/Confluence site before any live read or write.
- A Docker daemon for image builds; Forge CLI login for `forge lint` and deployment.

## Phase 5 verification results (this checkpoint)

Run from the source tree in this ZIP, Linux, Node 22.24, pnpm 9.15, Chrome from the system install via `PLAYWRIGHT_CHROMIUM_PATH`.

| Check                      | Command                  | Result                                                                                                                                   |
| -------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck                  | `pnpm run typecheck`     | pass (after `pnpm run build` created `@ghostline/core` output)                                                                           |
| Lint                       | `pnpm run lint`          | pass                                                                                                                                     |
| Format                     | `pnpm run format`        | pass (Prettier applied to 9 files)                                                                                                       |
| Production frontend build  | `pnpm run build`         | pass                                                                                                                                     |
| Unit and integration tests | `pnpm run test`          | core 116, actions 33, connectors 74, storage 45 (16 skipped, no PostgreSQL), web 36, forge 8, API 121 (3 skipped) — all non-skipped pass |
| Playwright browser suite   | `apps/web: pnpm run e2e` | 11 of 11 pass                                                                                                                            |

Changes made to reach a passing Playwright run:

- `apps/web/e2e/global-setup.ts` (new): seeds the labelled synthetic demo once before the suite.
- `apps/web/playwright.config.ts`: the web server now runs the Vite dev server instead of `vite preview`. A production build refuses development identity mode by design, so the suite cannot run against it.

Not run: the PostgreSQL-backed API and storage tests (`GHOSTLINE_TEST_PG_URL` not set), Docker, Forge lint/deploy, live Atlassian and live sign-in.
