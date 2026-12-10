import { defineConfig } from '@playwright/test';

// The orchestrator injects:
//   PTS_BASE_URL                 - from the `web` service
//   PW_TEST_CONNECT_WS_ENDPOINT  - from the `browser` service (Playwright reads it itself;
//                                  workers then connect instead of launching a browser)
// PTS_CHROMIUM is only needed when a worker launches its own browser.
export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: process.env.PTS_BASE_URL ?? 'http://127.0.0.1:4173',
    launchOptions: process.env.PTS_CHROMIUM ? { executablePath: process.env.PTS_CHROMIUM } : {},
  },
});
