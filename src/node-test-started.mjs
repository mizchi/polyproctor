// Preloaded (--import) by src/node-test-reporter.mjs into the processes node --test runs the test
// files in: each test's start (ms since the epoch), as a diagnostic the reporter turns into the
// test's `started_at` (proctor's TAP extension, src/results.ts) and does not print. node's reporter
// gets the events of a file that runs beside another only when the one before it has ended, so the
// time an event comes is not when the test started; this is the test's own process saying so.
//
// Only in a process node's runner started (NODE_TEST_CONTEXT), and not in the processes its tests
// start: it takes itself out of process.execArgv, which a test may pass on (spawn(process.execPath,
// [...process.execArgv, script])).
import { beforeEach } from 'node:test';

const self = import.meta.url;
const i = process.execArgv.indexOf(self);
if (i > 0 && process.execArgv[i - 1] === '--import') process.execArgv.splice(i - 1, 2);
if (process.env.NODE_TEST_CONTEXT) beforeEach((t) => t.diagnostic(`proctor:started_at ${Date.now()}`));
