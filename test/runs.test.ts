import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pruneRuns } from '../src/runs.ts';

test('--keep-runs: the newest runs stay, the older go, and what is not a run stays', () => {
  const runs = mkdtempSync(join(tmpdir(), 'ppr-runs-'));
  const ids = ['2026-12-18T16-30-47-413Z-optimized', '2026-12-18T16-45-26-241Z-optimized', '2026-12-17T09-00-00-000Z-sequential-calibrate', '2026-12-18T16-50-01-002Z-parallel'];
  for (const id of ids) {
    mkdirSync(join(runs, id, 'batches'), { recursive: true });
    writeFileSync(join(runs, id, 'result.json'), '{}');
  }
  mkdirSync(join(runs, 'notes'));
  writeFileSync(join(runs, '2026-12-01T00-00-00-000Z-a-file'), '');
  assert.deepEqual(pruneRuns(runs, 2), ['2026-12-17T09-00-00-000Z-sequential-calibrate', '2026-12-18T16-30-47-413Z-optimized']);
  assert.deepEqual(readdirSync(runs).sort(), ['2026-12-01T00-00-00-000Z-a-file', '2026-12-18T16-45-26-241Z-optimized', '2026-12-18T16-50-01-002Z-parallel', 'notes']);
  // as many as it keeps, or fewer: none go
  assert.deepEqual(pruneRuns(runs, 2), []);
  assert.deepEqual(pruneRuns(runs, 5), []);
  // 0 or less, or not a number, keeps them all; no runs yet, nothing to do
  assert.deepEqual(pruneRuns(runs, 0), []);
  assert.deepEqual(pruneRuns(runs, Number.NaN), []);
  assert.ok(existsSync(join(runs, '2026-12-18T16-45-26-241Z-optimized')));
  assert.deepEqual(pruneRuns(join(runs, 'none'), 1), []);
});
