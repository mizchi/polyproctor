#!/usr/bin/env node
// src/go-exec.sh without sh (Windows): go test -exec for the go adapter. It runs the test binary,
// through GOFLAGS' -exec if it has one (PROCTOR_GO_EXEC), and when the binary fails says its exit
// status as go test says it without -json ("exit status N").
//
// With --groups JSON (an array of argvs), it runs each in turn instead, its output as it comes, and
// fails when one does: a batch whose packages take different -run (src/adapters.ts).
import { spawnSync } from 'node:child_process';

if (process.argv[2] === '--groups') {
  let code = 0;
  for (const g of JSON.parse(process.argv[3])) {
    const r = spawnSync(g[0], g.slice(1), { stdio: 'inherit' });
    if (r.status !== 0) code = r.status ?? 1;
  }
  process.exit(code);
}
const argv = [...(process.env.PROCTOR_GO_EXEC ? [process.env.PROCTOR_GO_EXEC] : []), ...process.argv.slice(2)];
const r = spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' });
const s = r.status ?? 1;
if (s !== 0) process.stdout.write(`exit status ${s}\n`);
process.exit(s);
