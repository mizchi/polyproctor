import { defineConfig } from '@playwright/test';

// PROCTOR_BASE_URL and PW_TEST_CONNECT_WS_ENDPOINT come from the shop-web and browser services
// (proctor.generic.json), as in fixtures/playwright.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: process.env.PROCTOR_BASE_URL ?? 'http://127.0.0.1:4173',
    launchOptions: process.env.PROCTOR_CHROMIUM ? { executablePath: process.env.PROCTOR_CHROMIUM } : {},
  },
});
