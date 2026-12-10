import { defineConfig } from '@playwright/test';

// PTS_BASE_URL and PW_TEST_CONNECT_WS_ENDPOINT come from the flaky-web and browser services
// (pts.flaky.json). Retries stay off: pts retries (--retries=0 on the command line too).
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.PTS_BASE_URL ?? 'http://127.0.0.1:4173',
    launchOptions: process.env.PTS_CHROMIUM ? { executablePath: process.env.PTS_CHROMIUM } : {},
  },
});
