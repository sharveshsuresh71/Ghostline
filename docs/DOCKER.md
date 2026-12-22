# Docker Compose (PostgreSQL)

> **Status: written, not run.** No container engine was available in the environment that produced this release, so
> `docker compose up` has **not** been executed. Build and run it once on a machine with Docker, and record the result in
> `DEVELOPMENT_STATUS.md`. The PostgreSQL storage it uses **has** been tested against a real PostgreSQL 16 server.

## Prerequisites

- Docker Desktop (Windows, macOS) or Docker Engine with the Compose plugin (Linux).
- Ports 4000 and 8080 free on `127.0.0.1`.

## Run

```powershell
Copy-Item .env.example .env
# Edit .env: set POSTGRES_PASSWORD to a long random value. Do not reuse it anywhere else.
docker compose up --build
```

Then open <http://127.0.0.1:8080>. The `web` service serves the app and proxies `/api` to the `api` service.

## What runs

| Service    | Image                       | Published port   | Notes                                                                             |
| ---------- | --------------------------- | ---------------- | --------------------------------------------------------------------------------- |
| `postgres` | `postgres:16.6-alpine`      | none             | Data in the `ghostline-pgdata` volume. Health check with `pg_isready`.            |
| `api`      | built from `Dockerfile.api` | `127.0.0.1:4000` | Waits for PostgreSQL to be healthy. Health check on `/api/health`. Non-root user. |
| `web`      | built from `Dockerfile.web` | `127.0.0.1:8080` | nginx with security headers; waits for the API to be healthy.                     |

Check the state:

```powershell
docker compose ps
docker compose logs api --tail 50
```

Stop and keep data: `docker compose down`. Delete data too: `docker compose down -v` (this destroys the volumes).

## Production prerequisites

Do not use this Compose file as-is in production. Before a shared deployment you need:

1. A real identity layer in front of the API (the development header is not production authentication). Set
   `GHOSTLINE_ENV=production` for any non-local deployment, and confirm the API refuses requests without an identity.
2. TLS termination at a reverse proxy, with HSTS.
3. PostgreSQL with managed backups, a non-default role, network restrictions, and no published port.
4. Secrets from a secret manager, not from `.env`.
5. Rate limiting at the gateway.
6. Monitoring of the health endpoints and of the audit table size.
