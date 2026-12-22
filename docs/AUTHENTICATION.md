# Authentication, authorization and integrations

Status: implemented and tested locally. Live verification against a real identity provider and a real Atlassian site has **not** been performed. See "Not verified" below.

## Identity provider evaluation

Recommended: **Clerk** (or any OIDC provider that publishes a JWKS and signs with RS256 or ES256).

- The API verifies bearer tokens itself with `jose` against a JWKS URL. Any provider with a JWKS and an issuer works without code changes.
- Clerk's manual verification guide (fetched during this work) documents a JWKS source (`/.well-known/jwks.json` on the Frontend API, or `https://api.clerk.com/v1/jwks`), and checks `exp`, `nbf`, and `azp`. Session tokens have no `aud`, so the API supports `GHOSTLINE_OIDC_AUTHORIZED_PARTIES` (an allow-list of `azp` values) as an alternative to `GHOSTLINE_OIDC_AUDIENCE`.
- The sign-in layer in this repo (the web app login screen and token acquisition) is **not** built. The web app still uses the development header. A production web client must obtain a bearer token from the provider and send it as `Authorization: Bearer`.

## Implemented API controls

- Production (`GHOSTLINE_ENV=production`) refuses to start without sign-in configuration (fail closed).
- Algorithm allow-list RS256/ES256; `alg: none` and HMAC tokens rejected; required `exp`, `iat`, `sub`; issuer checked; audience or `azp` checked; clock tolerance 30 s; maximum token lifetime enforced.
- Every `/api` route requires a valid principal except `/api/health` and the OAuth callback. Public read routes are reachable anonymously only when `GHOSTLINE_PUBLIC_DEMO=1`, and then only for GET.
- Workspace isolation: each request needs `x-ghostline-workspace`. Membership is looked up per request. Non-members, missing memberships and missing workspaces all receive the same 403 response, so membership is not disclosed.
- RBAC roles: viewer, proposer, approver, executor, admin. Separation of duties: a proposer cannot approve their own proposal.
- Error messages for authentication failures are generic ("Invalid credentials").
- Helmet headers; CORS only for listed origins with credentials disabled; per-IP rate limit (default 300/min); `cache-control: no-store` on `/api`; request logs strip query strings so OAuth codes are not logged.
- Development-only demo endpoints (seed, mutate, reset) return 401 in production.

## Atlassian OAuth 2.0 (3LO)

- Authorize: PKCE S256, random single-use `state` stored with expiry, `audience=api.atlassian.com`, `prompt=consent`. Only approver or admin can start a connection.
- Callback: state consumed once; expired, unknown or reused states are refused with no audit record; the initiator's membership is re-checked at callback time; upstream error bodies are never returned to the client.
- Token storage: AES-256-GCM envelope with AAD bound to workspace, provider and cloud ID. Key is `GHOSTLINE_TOKEN_KEY` (32 bytes).
- Refresh: rotates the refresh token. If Atlassian rejects the refresh (400/401), the connection is revoked locally and the API returns `409 RECONNECT_REQUIRED`.
- Revocation: local only (erases token columns, sets `revoked_at`). Remote revocation is not called, so the grant remains valid at Atlassian until the user removes the app in Atlassian settings.
- Endpoints are fixed to `auth.atlassian.com` and `api.atlassian.com`. Atlassian routes are not registered in public-demo mode.
- Tests use a local fake Atlassian server. They verify PKCE, redirect URI, token encryption at rest, rotation, and revocation paths.

## Multi-tenant data

Only the `ws-demo` workspace is connected to the synthetic source. Other workspaces return an empty snapshot and `NO_SOURCE_CONNECTED` for settings and execution. Live Jira/Confluence reads are not yet wired to stored OAuth tokens.

## Public synthetic demo

`GHOSTLINE_PUBLIC_DEMO=1` (production only) serves synthetic data, anonymously, read-only. Writes return 401 without a token. Atlassian routes are not registered. The demo workspace holds no customer data and can perform no Jira writes.

## Forge

The Forge app (`apps/forge`) is a separate Atlassian-hosted surface that runs inside Jira and Confluence under Atlassian's own identity. It is not covered by the standalone API's sign-in or OAuth code. Its 8 unit tests pass. `forge lint` requires an Atlassian login and was not run successfully (`NOT_LOGGED_IN`).

## Not verified (requires access)

| Item                              | What is needed from you                                                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Live OIDC sign-in                 | Identity provider tenant: issuer URL, JWKS URL, audience or authorized party (for Clerk: your app origin), and a test user token |
| Atlassian OAuth                   | Atlassian app client ID and secret, a registered redirect URI, and a `GHOSTLINE_TOKEN_KEY` you generate                          |
| Live Jira/Confluence reads        | A test Atlassian site and an account with access                                                                                 |
| Forge deploy/lint                 | Atlassian login (`forge login`) and a development site                                                                           |
| Windows deployment                | A Windows machine with PowerShell and Node 22.13 or later                                                                        |
| Docker image and container health | A Docker daemon                                                                                                                  |
| Production PostgreSQL             | A managed database URL, backup policy, and connection limits                                                                     |
| Clerk `azp` behavior              | Live token to confirm the claim set                                                                                              |

## Render and Atlassian configuration (troubleshooting)

- The API starts only with a complete Atlassian set: `ATLASSIAN_CLIENT_ID`, `ATLASSIAN_CLIENT_SECRET`, `ATLASSIAN_REDIRECT_URI` and `GHOSTLINE_TOKEN_KEY`. Setting only some of them stops the process and the log lists the missing names.
- For the public demo on Render, remove `ATLASSIAN_CLIENT_ID` and `ATLASSIAN_CLIENT_SECRET`. The demo refuses Atlassian credentials by design.
- `{"error":"invalid_client"}` comes from Atlassian's token endpoint, not from GHOSTLINE. It means the client ID or secret does not match a registered Atlassian OAuth app, or the app is for a different client. Copy both values again from the Atlassian developer console into Render, and make sure `ATLASSIAN_REDIRECT_URI` exactly matches a callback URL registered in that app.
