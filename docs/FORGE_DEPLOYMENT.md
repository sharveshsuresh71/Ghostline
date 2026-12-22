# Forge app: what exists, what you must run, and what is unverified

## What is in `apps/forge`

- `manifest.yml`: one Jira **project page** (`jira:projectPage`, key `ghostline-command-center`) with a Custom UI resource
  (`src/frontend/build`), one resolver function (`index.handler`), and **read-only** scopes:
  `read:jira-work`, `read:jira-user`, `read:confluence-content.all`, `read:confluence-space.summary`.
  External fetch is disabled (`backend: []`).
- `src/index.ts`: Forge runtime entry. Binds Forge SQL (through `@forge/sql`), the native Jira request transport
  (through `@forge/api`, `requestJira`), and the resolvers `overview`, `listFindings`, `getFinding`, `scanProject`.
- `src/resolvers/handlers.ts`: resolver logic. Identity comes from the invocation context (`accountId`); the workspace is
  the Jira site (`cloudId`), so one site cannot read another site's findings. Request bodies never supply identity.
- `src/frontend`: a React Custom UI that calls only the resolvers, through `@forge/bridge`.

## What is verified

| Check                                                                                                                                | Result                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Resolver logic: live scan of a project through the Jira client, storage of findings, reads, site isolation, identity and input rules | **Passed** (8 tests), against SQLite and the fake Jira site. Not against Forge. |
| Custom UI builds to the manifest's resource path                                                                                     | **Passed** (`pnpm --filter @ghostline/forge run build`)                         |
| Forge app typechecks                                                                                                                 | **Passed**                                                                      |
| Structural check of the manifest (module, resource, handler, scopes, fetch)                                                          | **Passed**, by a local script. This is **not** `forge lint`.                    |

## What is NOT verified

- **`forge lint` has not passed.** The CLI requires you to log in first. It reported:
  `NOT_LOGGED_IN: Not logged in. Run forge login...`. The manifest's Forge schema has therefore **not** been validated by Atlassian's tooling.
- **Nothing has been deployed or installed.** No `forge deploy` or `forge install` has run.
- **Forge SQL** behaviour (DDL execution, parameter binding, affected rows) is unverified. The migrations are MySQL-dialect DDL.
- **The native transport** builds a route from a literal path (`route` tag, no interpolation). That is the intended use,
  but it has not been exercised against Jira through Forge.
- **Custom UI** has been built, not rendered inside Jira.
- **Scopes:** the scope names are taken from current Atlassian naming. Confirm them with `forge lint` once you are logged in.
- **Lifecycle and scheduled modules** are not included. Scans run only when a user asks for one.
- **Approvals and execution are not available in the Forge app** in this release. Only the web application has them.

## Steps only you can perform (require your Atlassian account)

1. Install the Forge CLI and log in:
   ```powershell
   cd apps\forge
   pnpm exec forge login          # follow the prompts; use an API token from id.atlassian.com
   pnpm exec forge settings set usage-analytics false
   ```
2. Validate the manifest with the real schema:
   ```powershell
   pnpm exec forge lint
   ```
   Fix any reported problem before going further. Record the output in `DEVELOPMENT_STATUS.md`.
3. Register the app. This replaces the placeholder `app.id` in `manifest.yml` with your real id:
   ```powershell
   pnpm exec forge register
   ```
4. Build and deploy to a development environment:
   ```powershell
   pnpm --filter @ghostline/forge run build
   pnpm exec forge deploy --environment development
   ```
5. Install the app on a **test** Jira site, then open a project and find the GHOSTLINE page:
   ```powershell
   pnpm exec forge install --environment development --site <your-test-site>.atlassian.net --product jira
   ```
6. Open the project, press **Scan project**, and confirm that findings appear. Confirm that a user without Jira access to a
   project cannot see its findings.
7. Only then consider `--environment production`. Do not publish to the Atlassian Marketplace without a separate review.

Record each step's real output in `DEVELOPMENT_STATUS.md`. If a step fails, do not claim the app works.
