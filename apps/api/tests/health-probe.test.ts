import { describe, it, expect } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/app.js";
import { probe } from "../src/health-probe.js";
import { makeIssuer } from "./support.js";

async function listenOn(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return (server.address() as { port: number }).port;
}

describe("container health probe", () => {
  it("reports healthy for the real API in production mode", async () => {
    const gl = await buildApp({
      dbPath: join(mkdtempSync(join(tmpdir(), "gl-hp-")), "gl.sqlite"),
      env: "production",
      oidc: (await makeIssuer()).oidc,
    });
    try {
      await gl.app.listen({ port: 0, host: "127.0.0.1" });
      const port = (gl.app.server.address() as { port: number }).port;
      expect(await probe(`http://127.0.0.1:${port}/api/health`)).toBe(true);
    } finally {
      await gl.close();
    }
  });

  it("reports unhealthy when the status is not ok, even with HTTP 200", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "degraded" }));
    });
    const port = await listenOn(server);
    try {
      expect(await probe(`http://127.0.0.1:${port}/api/health`)).toBe(false);
    } finally {
      server.close();
    }
  });

  it("reports unhealthy on a server error", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(500);
      res.end("boom");
    });
    const port = await listenOn(server);
    try {
      expect(await probe(`http://127.0.0.1:${port}/api/health`)).toBe(false);
    } finally {
      server.close();
    }
  });

  it("reports unhealthy when nothing is listening", async () => {
    const server = createServer();
    const port = await listenOn(server);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await probe(`http://127.0.0.1:${port}/api/health`)).toBe(false);
  });
});
