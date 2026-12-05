import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/browser", testMatch: "**/*.e2e.ts", workers: 1, retries: 0,
  timeout: Number(process.env.FBTERM_BROWSER_TIMEOUT_MS || 120_000) + Number(process.env.FBTERM_SOAK_SECONDS || 0) * 1000,
  use: { browserName: "chromium", headless: true, trace: "off" },
  reporter: [["list"], ["json", { outputFile: "test-results/browser/report.json" }]],
});
