import { defineConfig } from '@playwright/test';

// The bookshop's browser tests run against the whole stack (scripts/stack.mjs: the Go shipping
// service, the TypeScript API with the Rust pricing binary, the web storefront it serves). Under
// pts, PTS_BASE_URL comes from the rw-stack service and PW_TEST_CONNECT_WS_ENDPOINT from the
// browser service (pts.realworld.json); scripts/ci.mjs sets PTS_BASE_URL itself. Retries stay
// off: pts retries (--retries=0 on its command line too).
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.PTS_BASE_URL ?? 'http://127.0.0.1:8080',
    launchOptions: process.env.PTS_CHROMIUM ? { executablePath: process.env.PTS_CHROMIUM } : {},
  },
});
