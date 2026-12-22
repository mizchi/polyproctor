#!/usr/bin/env node
// npm run mutation: mutation tests of src/*.ts with mutator (@mizchi/mutator), ppr's tests run in
// Vitest (mutation/vitest.config.ts: mutator runs Vitest, Jest or Bun, not node:test; the tests' node:test
// is mutation/node-test.ts there). Options are mutator's (`npx mutator --help`), passed as they are.
//   npm run mutation                               the mutants in the changes since origin/main (the
//                                                  commits not pushed, and the working tree), or since
//                                                  HEAD without origin/main
//   npm run mutation -- --include src/comments.ts  every mutant of a file (a file of 1,000 lines: some
//                                                  4,000 mutants, hours; a rerun reuses what did not change)
//   npm run mutation -- --since HEAD~3             the mutants in the last three commits
// It needs Node.js 24 or later (mutator does); ppr itself runs on 22.18.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`error: mutator needs Node.js 24 or later; this is ${process.version}`);
  console.error('  fix: run it with Node 24, e.g. `nvm exec 24 npm run mutation` or `PATH=<node 24>/bin:$PATH npm run mutation`');
  process.exit(1);
}
const args = process.argv.slice(2);
if (!args.length) {
  const origin = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'origin/main'], { cwd: root, stdio: 'ignore' }).status === 0;
  args.push('--since', origin ? 'origin/main' : 'HEAD');
}
const cli = join(root, 'node_modules', '@mizchi', 'mutator', 'dist', 'cli.js');
const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, stdio: 'inherit' });
process.exit(r.status ?? 1);
