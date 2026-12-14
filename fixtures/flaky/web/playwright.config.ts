import { defineConfig } from '@playwright/test';

// PROCTOR_BASE_URL and PW_TEST_CONNECT_WS_ENDPOINT come from the flaky-web and browser services
// (proctor.flaky.json). Retries stay off: proctor retries (--retries=0 on the command line too).
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.PROCTOR_BASE_URL ?? 'http://127.0.0.1:4173',
    launchOptions: process.env.PROCTOR_CHROMIUM ? { executablePath: process.env.PROCTOR_CHROMIUM } : {},
  },
});
