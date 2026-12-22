import { defineConfig } from "vitest/config";

// Unit tests live in tests/. Browser tests in e2e/ are Playwright specs and must not run under Vitest.
export default defineConfig({
  test: { include: ["tests/**/*.test.ts"], exclude: ["e2e/**", "node_modules/**"] },
});
