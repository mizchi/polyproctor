import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('..', import.meta.url).pathname;

test('build: dist/ is stale when a source\'s content changed, whatever its time says', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ppr-build-'));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'src'));
  copyFileSync(join(root, 'scripts/build.mjs'), join(dir, 'scripts/build.mjs'));
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  writeFileSync(join(dir, 'src/a.ts'), 'export const a: number = 1;\n');
  const build = (...args: string[]) => spawnSync(process.execPath, [join(dir, 'scripts/build.mjs'), ...args], { encoding: 'utf8' });
  assert.equal(build('--check').status, 1);
  assert.match(build().stderr, /built 1 files/);
  assert.equal(build('--check').status, 0);
  // the same content at an older time: nothing to build
  const old = new Date('2020-01-01');
  utimesSync(join(dir, 'src/a.ts'), old, old);
  assert.equal(build('--check').status, 0);
  // other content, its time set back (a clock that went back, a tool that keeps times): stale
  writeFileSync(join(dir, 'src/a.ts'), 'export const a: number = 2;\n');
  utimesSync(join(dir, 'src/a.ts'), old, old);
  const r = build('--check');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /stale: a\.ts/);
  assert.match(build().stderr, /built 1 files/);
  assert.equal(build('--check').status, 0);
});
