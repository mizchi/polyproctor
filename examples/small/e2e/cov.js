// With PROCTOR_COVERAGE_DIR set (ppr sets it for the e2e suite), each test's JS coverage (V8, from
// Chromium) goes to a file there, named after the test, in the shape NODE_V8_COVERAGE writes. ppr then
// knows which lines of src/ and web/ each browser test ran, and `ppr run --affected` picks them.
// Copy this file into a project's e2e directory and import test and expect from it.
import { test as base } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export const test = base.extend({
  coverage: [
    async ({ page }, use, info) => {
      const dir = process.env.PROCTOR_COVERAGE_DIR;
      if (dir) await page.coverage.startJSCoverage({ resetOnNavigation: false });
      await use();
      if (!dir) return;
      const result = await page.coverage.stopJSCoverage();
      mkdirSync(dir, { recursive: true });
      const name = info.titlePath.slice(info.titlePath.findIndex((t) => t && info.file.endsWith(t)) + 1);
      writeFileSync(join(dir, `${info.testId}.json`), JSON.stringify({ test: { file: relative(process.cwd(), info.file), name }, result: result.map(({ source: _, ...s }) => s) }));
    },
    { auto: true },
  ],
});
export { expect } from '@playwright/test';
