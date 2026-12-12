import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
const runId = Date.now();
const mailbox = (process.env.RESONANCE_E2E_MAILBOX ??= path.resolve(
  "tmp",
  "e2e-auth-mail",
  String(runId),
));
export default defineConfig({
  testDir: "tests/browser",
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://127.0.0.1:5174",
    channel: "chrome",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 950 },
      },
    },
    {
      name: "mobile",
      use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" },
    },
  ],
  webServer: [
    {
      command: `MONGO_DB=resonance_e2e_${runId} PORT=4001 node --import tsx scripts/e2e-server.ts`,
      env: { AUTH_MAIL_DIR: mailbox, SMTP_URL: "" },
      url: "http://127.0.0.1:4001/api/v1/health",
      reuseExistingServer: false,
    },
    {
      command:
        "API_PROXY_TARGET=http://127.0.0.1:4001 npm run dev -w @resonance/web -- --port 5174",
      url: "http://127.0.0.1:5174",
      reuseExistingServer: false,
    },
  ],
});
