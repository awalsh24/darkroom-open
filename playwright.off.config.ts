// The same throwaway film and Chrome as playwright.config.ts, but with both add-on switches off: covers what
// e2e/*.spec.ts can't, since those all run against today's fully-featured defaults. Run with: npm run e2e
import { defineConfig } from "@playwright/test";
import { E2E_PORT, E2E_ROOT, E2E_SCHEMA } from "./e2e/env.js";

export default defineConfig({
  testDir: "e2e-off",
  workers: 1,
  timeout: 45000,
  reporter: "line",
  use: { baseURL: `http://localhost:${E2E_PORT}`, channel: "chrome", viewport: { width: 1440, height: 1000 } },
  webServer: {
    command: "node --import tsx server/index.ts",
    url: `http://localhost:${E2E_PORT}/api/health`,
    reuseExistingServer: false,
    env: {
      PORT: String(E2E_PORT),
      DARKROOM_MOCK: "1",
      DARKROOM_PROJECTS: E2E_ROOT,
      DARKROOM_DB_SCHEMA: E2E_SCHEMA,
      DARKROOM_PUBLISHING: "0",
      DARKROOM_DATA_COLLECTION: "0",
    },
  },
});
