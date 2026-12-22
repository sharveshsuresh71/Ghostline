# Windows setup (PowerShell, no Docker)

This runs the full synthetic demo on Windows 10 or 11 with PowerShell. It uses a local SQLite file.
For PostgreSQL, see [`DOCKER.md`](DOCKER.md).

## 1. Install the tools

Run these in an **elevated** PowerShell, or install each tool from its own site.

```powershell
winget install --id OpenJS.NodeJS.LTS --version 22.13.0 --exact --accept-source-agreements --accept-package-agreements
winget install --id Git.Git --accept-source-agreements --accept-package-agreements
```

Close and reopen PowerShell, then check the versions. Node must be **22.13.0 or later**, because the local database
uses `node:sqlite`, which that version provides.

```powershell
node --version        # v22.13.0 or later
corepack --version
```

## 2. Get the code

Extract `ghostline-release.zip` to a folder such as `C:\dev\ghostline`, then:

```powershell
cd C:\dev\ghostline
corepack enable
corepack prepare pnpm@9.15.9 --activate
pnpm --version        # 9.15.9
```

## 3. Install and build

```powershell
pnpm install --frozen-lockfile
pnpm -r run build
```

## 4. Start the synthetic demo

Open **two** PowerShell windows in `C:\dev\ghostline`.

Window 1, the API:

```powershell
$env:GHOSTLINE_ENV = "development"          # enables the demo identity header. Local use only.
$env:GHOSTLINE_DATA_DIR = ".\data"          # created automatically
$env:PORT = "4000"
$env:HOST = "127.0.0.1"
node apps\api\dist\server.js
```

Window 2, the web app:

```powershell
pnpm --filter @ghostline/web preview -- --host 127.0.0.1 --port 5173 --strictPort
```

Open <http://127.0.0.1:5173> in your browser. The first start seeds the synthetic organization automatically.

## 5. Check that it works

```powershell
Invoke-RestMethod http://127.0.0.1:4000/api/health
# expect: status ok, dataset SYNTHETIC
```

## Troubleshooting

| Symptom                                             | Cause and fix                                                                                            |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `node:sqlite` error or `ERR_UNKNOWN_BUILTIN_MODULE` | Node is older than 22.13. Install the version in step 1.                                                 |
| `EADDRINUSE` on 4000 or 5173                        | Another program uses the port. Stop it, or change `PORT` / the `--port` value.                           |
| The page shows "Not authorized"                     | Pick a development identity in the top-right control.                                                    |
| `pnpm` not found                                    | Run `corepack enable` again in a new window, then `corepack prepare pnpm@9.15.9 --activate`.             |
| Playwright cannot download a browser                | Browser download is optional for running the app. To run the browser tests, see `DEVELOPMENT_STATUS.md`. |
| Data looks wrong after experiments                  | Stop the API, delete `.\data`, and start again. The demo re-seeds.                                       |

To run the test suites on Windows: `pnpm run lint`, `pnpm run typecheck`, `pnpm run test`.
