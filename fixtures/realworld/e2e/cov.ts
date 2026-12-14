// The e2e tests' fixture (a copy of fixtures/flaky/web/e2e/cov.ts): with PROCTOR_COVERAGE_DIR set, each
// test's JS coverage (V8, from Chromium) goes to a file there, with the test it belongs to, in the
// shape NODE_V8_COVERAGE writes; the maps of the scripts that name a source map, as node's
// source-map-cache (src/coverage.ts readV8 maps their ranges onto the sources).
import { test as base } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export const test = base.extend<{ coverage: void }>({
  coverage: [
    async ({ page }, use, info) => {
      const dir = process.env.PROCTOR_COVERAGE_DIR;
      if (dir) await page.coverage.startJSCoverage({ resetOnNavigation: false });
      await use();
      if (!dir) return;
      const result = await page.coverage.stopJSCoverage();
      // a script that names a source map (a dev server's transformed TS, a bundle): the map and the
      // lengths of the script's lines, as node writes them (source-map-cache)
      const maps: Record<string, { lineLengths: number[]; data: unknown; url: string | null }> = {};
      for (const s of result) {
        const src = s.source ?? '';
        const at = src.lastIndexOf('//# sourceMappingURL=');
        const ref = at < 0 ? undefined : /^\/\/# sourceMappingURL=(\S+)\s*$/.exec(src.slice(at))?.[1];
        if (!ref) continue;
        try {
          const url = new URL(ref, s.url);
          const comma = url.href.indexOf(',');
          const text =
            url.protocol === 'data:'
              ? url.href.slice(0, comma).endsWith(';base64')
                ? Buffer.from(url.href.slice(comma + 1), 'base64').toString()
                : decodeURIComponent(url.href.slice(comma + 1))
              : url.protocol === 'file:'
                ? readFileSync(url, 'utf8')
                : await (await page.request.get(url.href)).text();
          maps[s.url] = { lineLengths: src.split(/\n|\u2028|\u2029/).map((l) => l.length), data: JSON.parse(text), url: url.protocol === 'data:' ? null : url.href };
        } catch {
          // no map: the script's own offsets
        }
      }
      mkdirSync(dir, { recursive: true });
      // titlePath: [project?, file relative to testDir, ...describes, title]
      const name = info.titlePath.slice(info.titlePath.findIndex((t) => t && info.file.endsWith(t)) + 1);
      writeFileSync(
        join(dir, `${info.testId}.json`),
        JSON.stringify({ test: { file: relative(process.cwd(), info.file), name }, result: result.map(({ source: _, ...s }) => s), ...(Object.keys(maps).length ? { 'source-map-cache': maps } : {}) }),
      );
    },
    { auto: true },
  ],
});
export { expect } from '@playwright/test';
