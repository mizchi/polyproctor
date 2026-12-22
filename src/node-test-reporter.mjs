// A node:test reporter that writes TAP 14 with `location` on every test point, so that a stream
// of several files says which file each passing test is in (node's own TAP reporter gives the
// location of failures and suites only). Plain JavaScript, so that any Node with the test
// runner can load it:
//
//   node --test --test-reporter=<this file> test/*.test.mjs
//
// The format is the one src/results.ts reads (`tap`). Each test point says when the test started
// (`started_at`, ms since the epoch: proctor's extension). Where the files run in processes of their
// own (node's default), the events of a file come when the files before it have ended, so it adds
// src/node-test-started.mjs to the processes' flags (process.execArgv, which node's runner starts
// them with), and each test's process says when the test started, in a diagnostic this reporter
// takes and does not print. Where they run in this process (test isolation none), the events come as
// they happen: a test's start is when it is dequeued. A file that does not load (an import that is
// not there) fails as a test node names by the file's path; in this process it has no location
// (in a process of its own it has the file's): its location is the file's (§97), so that the
// failure is the file's unit.

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const yamlString = (s) => (/^[\w .,:/@()-]*$/.test(s) && !/^\s|\s$|: /.test(s) ? s : JSON.stringify(s));
const escape = (s) => String(s).replace(/\\/g, '\\\\').replace(/#/g, '\\#').replace(/\n/g, ' ');

const inProcess = process.execArgv.some((x) => /^--(experimental-)?test-isolation=none$/.test(x));
const started = new URL('./node-test-started.mjs', import.meta.url).href;
if (!inProcess && !process.execArgv.includes(started)) process.execArgv.push('--import', started);
const STARTED = /^proctor:started_at (\d+)$/;
/** the events this reporter writes something for */
const WRITTEN = new Set(['test:start', 'test:pass', 'test:fail', 'test:plan', 'test:diagnostic']);

export default async function* tap(source) {
  yield 'TAP version 14\n';
  // a test's point waits for the diagnostic its process sends after it (its start)
  let held;
  const flush = () => {
    const h = held;
    held = undefined;
    return h ? h.text(h.startedAt) : '';
  };
  // in this process: when a test was dequeued (by its file, nesting and name, in order)
  const dequeued = new Map();
  const keyOf = (data) => `${data.file ?? ''}\0${data.nesting ?? 0}\0${data.name}`;
  for await (const { type, data } of source) {
    if (type === 'test:diagnostic' && STARTED.test(String(data.message))) {
      if (held && held.nesting === (data.nesting ?? 0)) held.startedAt = Number(STARTED.exec(data.message)[1]);
      continue;
    }
    if (type === 'test:dequeue' && inProcess) {
      const k = keyOf(data);
      dequeued.set(k, [...(dequeued.get(k) ?? []), Date.now()]);
    }
    // what node reports as it happens (a test queued, taken, done) comes between a test's point and
    // its start, from the files that run beside it: only what is written lets the point go (§102)
    if (!WRITTEN.has(type) || (type === 'test:diagnostic' && data.nesting)) continue;
    if (held) yield flush();
    const indent = '    '.repeat(data?.nesting ?? 0);
    if (type === 'test:start') yield `${indent}# Subtest: ${escape(data.name)}\n`;
    else if (type === 'test:pass' || type === 'test:fail') {
      const d = data.details ?? {};
      const ok = type === 'test:pass';
      const directive = data.skip !== undefined ? ` # SKIP${typeof data.skip === 'string' ? ` ${escape(data.skip)}` : ''}` : data.todo !== undefined ? ` # TODO${typeof data.todo === 'string' ? ` ${escape(data.todo)}` : ''}` : '';
      const y = [`duration_ms: ${d.duration_ms ?? 0}`, `type: '${d.type ?? 'test'}'`];
      const file = data.file ?? (!data.nesting && typeof data.name === 'string' && data.name && existsSync(data.name) ? resolve(data.name) : undefined);
      if (file) y.push(`location: ${yamlString(`${file}:${data.line ?? 1}:${data.column ?? 1}`)}`);
      if (!ok && d.error) {
        const err = d.error.cause ?? d.error;
        if (d.error.failureType) y.push(`failureType: '${d.error.failureType}'`);
        y.push(`error: ${yamlString(String(err.message ?? err).split('\n')[0])}`);
        if (err.stack) y.push('stack: |-', ...String(err.stack).split('\n').map((l) => `  ${l}`));
      }
      const at = inProcess ? dequeued.get(keyOf(data))?.shift() : undefined;
      held = {
        nesting: data.nesting ?? 0,
        startedAt: at,
        text: (startedAt) => {
          const ys = startedAt !== undefined && d.type !== 'suite' ? [...y.slice(0, 1), `started_at: ${startedAt}`, ...y.slice(1)] : y;
          return `${indent}${ok ? 'ok' : 'not ok'} ${data.testNumber} - ${escape(data.name)}${directive}\n${indent}  ---\n${ys.map((l) => `${indent}  ${l}\n`).join('')}${indent}  ...\n`;
        },
      };
    } else if (type === 'test:plan') yield `${indent}1..${data.count}\n`;
    else if (type === 'test:diagnostic' && !data.nesting) yield `# ${String(data.message).replace(/\n/g, '\n# ')}\n`;
  }
  if (held) yield flush();
}
