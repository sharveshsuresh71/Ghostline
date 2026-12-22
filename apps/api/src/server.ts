import { mkdirSync } from "node:fs";
import { buildApp } from "./app.js";

const port = Number(process.env["PORT"] ?? 4000);
const host = process.env["HOST"] ?? "127.0.0.1";
const dataDir = process.env["GHOSTLINE_DATA_DIR"] ?? "./data";
// Fail closed: development identity is enabled only when GHOSTLINE_ENV is explicitly set to "development".
const env = process.env["GHOSTLINE_ENV"] === "development" ? "development" : "production";

// A fresh checkout has no data directory yet. Create it so the first start does not fail.
mkdirSync(dataDir, { recursive: true });
// GHOSTLINE_DATABASE_URL selects PostgreSQL. Without it the local SQLite file is used.
const databaseUrl = process.env["GHOSTLINE_DATABASE_URL"] || undefined;
const gl = await buildApp({ dbPath: `${dataDir}/ghostline.sqlite`, ...(databaseUrl ? { databaseUrl } : {}), dataDir, env, logger: true });
const count = (await gl.repo.listFindings({ workspaceId: "ws-demo" })).length;
if (count === 0) await gl.seed();
await gl.app.listen({ port, host });
