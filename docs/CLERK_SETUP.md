# Clerk sign-in setup

GHOSTLINE uses Clerk's SDK in the browser and verifies Clerk session tokens in the API.

## 1. Clerk dashboard

- Create an application. Enable Email and any social providers you want.
- Copy the **Publishable key** (`pk_...`) and the **Frontend API** URL (the issuer, for example `https://<name>.clerk.accounts.dev`).
- Under Domains, add your Vercel URL.

## 2. Vercel (web)

Set these for Production, then redeploy with "Clear build cache":

- `VITE_AUTH_MODE` = `oidc`
- `VITE_CLERK_PUBLISHABLE_KEY` = the `pk_...` key
- `VITE_API_BASE_URL` = your Render API URL (no trailing slash)

Delete `CLERK_SECRET_KEY`, `VITE_CLERK_SECRET`, and any other secret from Vercel. The browser never needs them.
Delete `VITE_OIDC_CLIENT_ID` and `VITE_OIDC_ISSUER` if you use Clerk only; they are for the generic OIDC fallback.

## 3. Render (API)

Set these, then redeploy:

- `GHOSTLINE_ENV` = `production`
- Remove `GHOSTLINE_PUBLIC_DEMO` (the demo flag disables sign-in).
- `GHOSTLINE_OIDC_ISSUER` = the Clerk Frontend API URL
- `GHOSTLINE_OIDC_JWKS_URL` = `<issuer>/.well-known/jwks.json`
- `GHOSTLINE_OIDC_AUTHORIZED_PARTIES` = your Vercel URL, for example `https://your-app.vercel.app`
- `GHOSTLINE_CORS_ORIGINS` = your Vercel URL
- `GHOSTLINE_DATABASE_URL` = your Neon connection string (secret)
- `GHOSTLINE_BOOTSTRAP_ADMIN_SUBJECT` = the Clerk user ID of the first admin (`user_...`, shown in the Clerk dashboard)

Clerk session tokens have no `aud` claim, so the API checks `azp` against `GHOSTLINE_OIDC_AUTHORIZED_PARTIES`.

## 4. Access

Signing in with Clerk proves identity. Workspace access is still granted by GHOSTLINE membership. A new user sees "Not authorized" until an admin adds their Clerk user ID to a workspace.

## Routes

- `/sign-in` and `/sign-up` use Clerk's prebuilt forms.
- Social login returns to `/sign-in/sso-callback`, which is handled automatically.

## Troubleshooting

- `invalid_client` no longer comes from this flow. Clerk's SDK uses the publishable key, not an OAuth client ID.
- If sign-in loops, check that the Vercel URL is in the Clerk domains and in `GHOSTLINE_OIDC_AUTHORIZED_PARTIES`.
- If the Command Center says "Not authorized", the signed-in user has no workspace membership yet.
