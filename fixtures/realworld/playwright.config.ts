import { defineConfig } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// The bookshop's browser tests run against the whole stack (scripts/stack.mjs: the Go shipping
// service, the TypeScript API with the Rust pricing binary, the web storefront it serves). Under
// proctor, PROCTOR_BASE_URL comes from the rw-stack service and PW_TEST_CONNECT_WS_ENDPOINT from the
// browser service (proctor.realworld.json); scripts/ci.mjs sets PROCTOR_BASE_URL itself. Retries stay
// off: proctor retries (--retries=0 on its command line too).

/** PROCTOR_CHROMIUM, else the newest Chromium in PLAYWRIGHT_BROWSERS_PATH (which need not be the one this Playwright pins) */
function chromium(): string | undefined {
  if (process.env.PROCTOR_CHROMIUM) return process.env.PROCTOR_CHROMIUM;
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!base || !existsSync(base)) return undefined;
  const dirs = readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return dirs.map((d) => join(base, d, 'chrome-linux64', 'chrome')).find((p) => existsSync(p));
}
const executablePath = chromium();

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.PROCTOR_BASE_URL ?? 'http://127.0.0.1:8080',
    launchOptions: executablePath ? { executablePath } : {},
  },
});
