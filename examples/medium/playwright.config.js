import { defineConfig } from '@playwright/test';

// The browser tests run against the whole stack (scripts/stack.mjs: the delivery service and the API,
// which serves web/). Under ppr, PROCTOR_BASE_URL comes from the "stack" service and
// PW_TEST_CONNECT_WS_ENDPOINT from the "browser" service. Retries stay off: ppr retries.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  retries: 0,
  use: {
    baseURL: process.env.PROCTOR_BASE_URL ?? 'http://127.0.0.1:8080',
    launchOptions: process.env.PROCTOR_CHROMIUM ? { executablePath: process.env.PROCTOR_CHROMIUM } : {},
  },
});
