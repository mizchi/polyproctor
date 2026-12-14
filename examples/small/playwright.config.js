import { defineConfig } from '@playwright/test';

// Under ppr, PROCTOR_BASE_URL comes from the "site" service (a static server of this directory) and
// PW_TEST_CONNECT_WS_ENDPOINT from the "browser" service: one Chromium for every worker and batch.
// Retries stay off here: ppr retries the failed tests, and tells flaky from failed.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  retries: 0,
  use: {
    baseURL: process.env.PROCTOR_BASE_URL ?? 'http://127.0.0.1:8080',
    launchOptions: process.env.PROCTOR_CHROMIUM ? { executablePath: process.env.PROCTOR_CHROMIUM } : {},
  },
});
