// The same tests for node:test and vitest, to compare proctor with the runners themselves.
//   node fixtures/bench/gen.mjs
// tiny: FILES files of TESTS tests that do nothing (the runners' and proctor' fixed costs)
// work: the same, each test spinning a fixed number of iterations (about WORK_MS ms of CPU here)
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const FILES = 40;
const TESTS = 10;
const WORK_ITERS = 400_000;

const spin = `export function spin(n) {
  let x = 0;
  for (let i = 0; i < n; i++) x = (x + Math.sqrt(i * 7 + x)) % 1e9;
  return x;
}
`;

function body(kind, i, iters) {
  const imp = kind === 'vitest' ? "import { describe, expect, test } from 'vitest';" : "import { describe, test } from 'node:test';\nimport assert from 'node:assert/strict';";
  const check = (expr) => (kind === 'vitest' ? `expect(${expr}).toBeGreaterThanOrEqual(0)` : `assert.ok(${expr} >= 0)`);
  const lines = [imp, iters ? `import { spin } from '../spin.mjs';` : '', '', `describe('file ${i}', () => {`];
  for (let t = 1; t <= TESTS; t++) lines.push(`  test('case ${t}', () => {`, `    ${check(iters ? `spin(${iters})` : String(t))};`, '  });');
  lines.push('});', '');
  return lines.filter((l, j) => j !== 1 || l).join('\n');
}

for (const [set, iters] of [['tiny', 0], ['work', WORK_ITERS]]) {
  for (const kind of ['node', 'vitest']) {
    const dir = join(here, `${kind}-${set}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, 'tests'), { recursive: true });
    if (iters) writeFileSync(join(dir, 'spin.mjs'), spin);
    for (let i = 1; i <= FILES; i++) {
      const name = `f${String(i).padStart(2, '0')}.test.${kind === 'vitest' ? 'ts' : 'mjs'}`;
      writeFileSync(join(dir, 'tests', name), body(kind, i, iters));
    }
    if (kind === 'vitest') writeFileSync(join(dir, 'vitest.config.ts'), "import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({ test: { include: ['tests/**/*.test.ts'] } });\n");
  }
}
console.log(`wrote ${FILES} files x ${TESTS} tests for node and vitest, tiny and work (${WORK_ITERS} iterations a test)`);
