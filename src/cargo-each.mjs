#!/usr/bin/env node
// cargo test, a process per test, for the cargo adapter with coverage per test (coverage.perTest):
//
//   node src/cargo-each.mjs [--threads K] [--coverage DIR] [--only PATH]... -- [cargo test's target flags]
//
// Run in a package's root, with the environment cargo test would get (RUSTFLAGS, CARGO_TARGET_DIR).
// It builds the test binaries (cargo test --no-run), lists each one's tests (--list), those --only
// names when there are some, and runs each test alone in its binary (--exact PATH), K at a time.
// What it prints is cargo test's stream (src/results.ts, libtest): a Running line per binary, then
// each test's own libtest output as it ends, so that the libtest parser reads it as it would read
// one binary's. With --coverage, each test's process writes its LLVM profile to DIR/NNNN beside
// DIR/NNNN/test.json, the test it belongs to (src/coverage.ts, readLlvm): coverage per test, at the
// cost of a process per test.

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';

const dash = process.argv.indexOf('--');
const { values: a } = parseArgs({ args: process.argv.slice(2, dash < 0 ? undefined : dash), options: { threads: { type: 'string', default: '1' }, coverage: { type: 'string' }, only: { type: 'string', multiple: true } } });
const flags = dash < 0 ? [] : process.argv.slice(dash + 1);
const cwd = process.cwd();
const say = (s) => process.stdout.write(s);
const threads = Math.max(1, Number(a.threads) || 1);
const only = a.only?.length ? new Set(a.only) : undefined;

// the build and the lists: their profiles (a build script's, a binary's --list) go where no test's
// is (readLlvm reads the directories with a test.json, and the top one)
const aside = { ...process.env, ...(a.coverage ? { LLVM_PROFILE_FILE: join(a.coverage, 'build', '%m-%p.profraw') } : {}) };
const build = spawnSync('cargo', ['test', '--no-run', '--message-format=json-render-diagnostics', ...flags], { cwd, encoding: 'utf8', maxBuffer: 256 << 20, env: aside });
say(build.stderr);
if (build.status !== 0) process.exit(build.status ?? 101);
const bins = [];
for (const line of build.stdout.split('\n')) {
  if (!line.startsWith('{')) continue;
  const e = JSON.parse(line);
  if (e.reason === 'compiler-artifact' && e.profile?.test && e.executable) bins.push({ src: relative(cwd, e.target.src_path), exe: e.executable, lib: e.target.kind.includes('lib') });
}

let n = 0;
let failed = false;
for (const b of bins) {
  const listed = spawnSync(b.exe, ['--list', '--format', 'terse'], { cwd, encoding: 'utf8', env: aside });
  const tests = listed.stdout
    .split('\n')
    .flatMap((l) => (l.endsWith(': test') ? [l.slice(0, -': test'.length)] : []))
    .filter((t) => !only || only.has(t));
  say(`     Running ${b.lib ? 'unittests ' : ''}${b.src} (${relative(cwd, b.exe)})\n`);
  if (!tests.length) {
    say('\nrunning 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n');
    continue;
  }
  const queue = [...tests];
  const one = (name) =>
    new Promise((done) => {
      const dir = a.coverage ? join(a.coverage, String(++n).padStart(4, '0')) : undefined;
      if (dir) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'test.json'), JSON.stringify({ file: b.src, name: name.split('::') }));
      }
      const env = { ...process.env, CARGO_MANIFEST_DIR: cwd, ...(dir ? { LLVM_PROFILE_FILE: join(dir, '%m-%p.profraw') } : {}) };
      const t0 = performance.now();
      const p = spawn(b.exe, ['--exact', name, '--test-threads=1'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks = [];
      p.stdout.on('data', (c) => chunks.push(c));
      p.stderr.on('data', (c) => chunks.push(c));
      p.on('close', (code) => {
        if (code !== 0) failed = true;
        // the test's time, its process's (stable libtest gives none): as --report-time writes it
        const secs = ((performance.now() - t0) / 1000).toFixed(3);
        say(Buffer.concat(chunks).toString('utf8').replace(/^(test \S+ \.\.\. (?:ok|FAILED))$/m, `$1 <${secs}s>`));
        done();
      });
    });
  const worker = async () => {
    while (queue.length) await one(queue.shift());
  };
  await Promise.all(Array.from({ length: Math.min(threads, tests.length) }, worker));
}
process.exit(failed ? 101 : 0);
