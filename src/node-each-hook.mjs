// Preloaded (--import) by src/node-each.mjs into a node --test process (test isolation none, one test
// file): V8's precise coverage from inside the process, taken between its tests. Taking it resets
// V8's counters, so each take holds what ran since the one before. With PTS_EACH_OUT=<file>, it
// writes there, at exit, the takes in order (chunks):
//
//   import   before the first test: the file's load (its imports, its top level, its before hooks)
//   test     from a test's start to its end, or to its first subtest's start, or between two of its
//            subtests: what the test ran itself (its beforeEach and afterEach hooks too)
//   between  after a test, before the next one: what the one before left running (a timer) and what
//            the next one's suite set up (a describe's before hook)
//   end      after the last test, to the exit
//
// A test by its full name (t.fullName, the path of titles joined by ' > ', as the TAP reports
// them). overlap: tests ran at once (concurrency in the file), and the chunks are not theirs alone.
// Of a chunk, the scripts of file: URLs that ran (not node's own, not node_modules', not this one).

import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { afterEach, beforeEach } from 'node:test';

const out = process.env.PTS_EACH_OUT;
if (out) {
  const s = new Session();
  s.connect();
  // a session on the main thread answers at once
  const post = (method, params) => {
    let r;
    let err;
    s.post(method, params, (e, x) => {
      err = e;
      r = x;
    });
    if (err) throw err;
    return r;
  };
  post('Profiler.enable');
  post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const self = import.meta.url;
  const ran = (script) => script.functions.some((f) => f.ranges.some((r) => r.count > 0));
  const take = () => post('Profiler.takePreciseCoverage').result.filter((x) => x.url.startsWith('file:') && x.url !== self && !x.url.includes('/node_modules/') && ran(x));
  const chunks = [];
  const open = [];
  let last;
  let overlap = false;
  const nameOf = (t) => t.fullName ?? t.name;
  const guard = (f) => (t) => {
    try {
      f(nameOf(t));
    } catch {
      overlap = true;
    }
  };
  beforeEach(
    guard((name) => {
      const result = take();
      const parent = open.at(-1);
      if (parent !== undefined) {
        // a subtest: what ran since is its parent's; a test that is not under the open one ran beside it
        if (!name.startsWith(`${parent} > `)) overlap = true;
        chunks.push({ at: 'test', test: parent, result });
      } else chunks.push(last === undefined ? { at: 'import', result } : { at: 'between', prev: last, next: name, result });
      open.push(name);
    }),
  );
  afterEach(
    guard((name) => {
      const result = take();
      if (open.at(-1) !== name) overlap = true;
      chunks.push({ at: 'test', test: name, result });
      const i = open.lastIndexOf(name);
      if (i >= 0) open.splice(i, 1);
      last = name;
    }),
  );
  process.on('exit', () => {
    try {
      chunks.push({ at: 'end', result: take() });
      writeFileSync(out, JSON.stringify({ overlap, chunks }));
    } catch {
      // no coverage, the run as it was
    }
  });
}
