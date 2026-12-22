import { mkdirSync } from "node:fs";
import { buildApp } from "./app.js";
import { loadAppOptions } from "./config.js";

const port = Number(process.env["PORT"] ?? 4000);
// Bind to all interfaces by default so hosts like Render can reach the server. Set HOST to override.
const host = process.env["HOST"] ?? "0.0.0.0";
const dataDir = process.env["GHOSTLINE_DATA_DIR"] ?? "./data";

// A fresh checkout has no data directory yet. Create it so the first start does not fail.
mkdirSync(dataDir, { recursive: true });
// Invalid or incomplete configuration stops the process before it listens. Production fails closed.
const options = loadAppOptions(process.env, dataDir);
const gl = await buildApp(options);
const count = (await gl.repo.listFindings({ workspaceId: "ws-demo" })).length;
if (count === 0) await gl.seed();
await gl.app.listen({ port, host });
