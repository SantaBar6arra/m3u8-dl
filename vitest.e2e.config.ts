import { defineConfig } from "vitest/config";

// End-to-end tests: load the built extension (.output/chrome-mv3) into
// Playwright's Chromium. Run with `npm run test:e2e`, which builds first.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/e2e/**/*.e2e.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
