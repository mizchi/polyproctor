import { defineConfig } from '@playwright/test';

// Every app's browser tests. Under ppr, PROCTOR_BASE_URL comes from the "apps" service (a static server
// of apps/) and PW_TEST_CONNECT_WS_ENDPOINT from the "browser" service. Retries stay off: ppr retries.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  retries: 0,
  use: {
    baseURL: process.env.PROCTOR_BASE_URL ?? 'http://127.0.0.1:8080',
    launchOptions: process.env.PROCTOR_CHROMIUM ? { executablePath: process.env.PROCTOR_CHROMIUM } : {},
  },
});
