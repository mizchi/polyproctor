// The LLVM profiles of a run, merged and exported as LCOV several at once (src/coverage.ts,
// readLlvm): one job per test and binary, `llvm-profdata merge` then `llvm-cov export`, as many at
// a time as there are cores. A test's two processes take some 50ms, most of it llvm-cov loading the
// binary's coverage mapping; a run of 55 Rust tests one after another took 3s of the 3.2s its
// coverage took to read.
//
//   node src/llvm-export.mjs < jobs.json
//   jobs: { profdata, cov, ignore, jobs: [{ files: [profraw...], merged, bin, out, json? }] }
// Each job's LCOV goes to its out file, and with json its export as JSON too (llvm-cov's regions:
// the segments of each file, no functions); exit 1 with the failing job's error on stderr. A profile
// llvm-profdata cannot read (a process killed while it wrote it) is left out of the merge; a job
// none of whose profiles it reads exports nothing (an empty out).

import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
const { profdata, cov, ignore, jobs } = JSON.parse(readFileSync(0, 'utf8'));
let next = 0;
let failed;
async function worker() {
  while (next < jobs.length && !failed) {
    const j = jobs[next++];
    try {
      try {
        await run(profdata, ['merge', '-sparse', '--failure-mode=all', ...j.files, '-o', j.merged]);
      } catch {
        writeFileSync(j.out, '');
        continue;
      }
      await run('/bin/sh', ['-c', '"$0" export -format=lcov -instr-profile="$1" -ignore-filename-regex="$2" "$3" > "$4"', cov, j.merged, ignore, j.bin, j.out]);
      if (j.json) await run('/bin/sh', ['-c', '"$0" export -format=text -skip-functions -instr-profile="$1" -ignore-filename-regex="$2" "$3" > "$4"', cov, j.merged, ignore, j.bin, j.json]);
    } catch (e) {
      failed = `${j.bin}: ${e.stderr || e.message}`;
    }
  }
}
await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs.length, availableParallelism())) }, worker));
if (failed) {
  process.stderr.write(`${failed}\n`);
  process.exit(1);
}
