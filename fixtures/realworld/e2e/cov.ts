// The e2e tests' fixture (a copy of fixtures/flaky/web/e2e/cov.ts): with PROCTOR_COVERAGE_DIR set, each
// test's JS coverage (V8, from Chromium) goes to a file there, with the test it belongs to, in the
// shape NODE_V8_COVERAGE writes; a script's text only when it names a source map (src/coverage.ts
// readV8 maps its ranges onto the sources).
import { test as base } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export const test = base.extend<{ coverage: void }>({
  coverage: [
    async ({ page }, use, info) => {
      const dir = process.env.PROCTOR_COVERAGE_DIR;
      if (dir) await page.coverage.startJSCoverage({ resetOnNavigation: false });
      await use();
      if (!dir) return;
      const result = await page.coverage.stopJSCoverage();
      mkdirSync(dir, { recursive: true });
      // titlePath: [project?, file relative to testDir, ...describes, title]
      const name = info.titlePath.slice(info.titlePath.findIndex((t) => t && info.file.endsWith(t)) + 1);
      writeFileSync(
        join(dir, `${info.testId}.json`),
        JSON.stringify({ test: { file: relative(process.cwd(), info.file), name }, result: result.map(({ source, ...s }) => (source?.includes('sourceMappingURL=') ? { ...s, source } : s)) }),
      );
    },
    { auto: true },
  ],
});
export { expect } from '@playwright/test';
