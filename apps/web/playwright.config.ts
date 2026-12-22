import { defineConfig, devices } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(here, "../../.e2e-data");
// Optional path to a Chromium binary, for environments where Playwright's browser download is blocked.
const executablePath = process.env["PLAYWRIGHT_CHROMIUM_PATH"] || undefined;

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: "http://127.0.0.1:5173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
    },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node ../api/dist/server.js",
      url: "http://127.0.0.1:4000/api/health",
      reuseExistingServer: false,
      timeout: 60_000,
      env: { GHOSTLINE_ENV: "development", GHOSTLINE_DATA_DIR: dataDir, PORT: "4000", HOST: "127.0.0.1" },
    },
    {
      command: "pnpm exec vite --port 5173 --strictPort --host 127.0.0.1",
      url: "http://127.0.0.1:5173",
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
