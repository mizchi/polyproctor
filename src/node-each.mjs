#!/usr/bin/env node
// node --test, for the command adapter with coverage per test (proctor.flaky.json):
//
//   node src/node-each.mjs [--concurrency K] [--coverage DIR] [--grep RE] [--no-children] -- FILE...
//
// Run in the package's root. A unit is a test file. Each runs in a process of its own, and in that
// process alone (test isolation none), K at a time; with --grep, the tests whose names (titles joined
// by spaces) the regex matches (--test-name-pattern, proctor's {grep}). node runs a subtest only when
// its parent runs, and a test() parent whose name does not match does not (a describe's members run
// on their own): a name of the grep (src/affected.ts, grepOf) none of whose tests ran, under a parent
// the file names by a string literal, runs again in a second process of the file, its parent's name
// as the pattern (^name$: the parent and all of its subtests). Under PROCTOR_GREPS (a JSON file of
// each file's pattern, null for all of it: a batch of whole units and some tests of others,
// src/executor.ts), a file's own pattern there instead of --grep.
//
// What it prints is TAP 14 (src/node-test-reporter.mjs): each process's stream as it ends, the
// header and the plan once. With --coverage, each process preloads src/node-each-hook.mjs, which
// takes V8's coverage between its tests (a take resets the counts), and each case the TAP reports
// gets a file in DIR with `test: { file, name, ms }`, `reads`, the files it read, and the source maps
// of its scripts that name one (src/coverage.ts, readV8), the first file a TS script node transformed
// is in with its generated text (readV8 reads the files in order: it need not transform it again): coverage per test,
// in a process per file. A case's coverage is what ran while it ran, while its parent tests ran (a
// subtest runs inside its parent), between it and the tests on either side of it (a timer it left, a
// suite's before hook), and the file's load and end (each test's process would have run them). When
// the tests of a file ran at once (concurrency in the file), the file's coverage (no `test`), kept
// only when a test ran. The processes a chunk's tests started (child_process) write node's own
// coverage in the chunk's directory (src/node-each-hook.mjs): their scripts that ran are in the
// files of the cases the chunk is theirs, as the case's own. Run where NODE_V8_COVERAGE is set (an
// outer node-each's test started this one), those directories go there as well, once read. And
// the files those processes read (src/node-reads-hook.cjs, reads-*.txt in the chunk's directory): in
// the reads of the chunk's cases (under PROCTOR_EACH_READS, an outer node-each's chunk, they go there
// as well). With --no-children, a test's coverage and reads are its process's alone (the children's
// coverage costs V8's counting in them, and the files they write: 3.4MB a process, most of it node's
// own scripts).

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const dash = process.argv.indexOf('--');
const { values: a, positionals } = parseArgs({ args: process.argv.slice(2, dash < 0 ? undefined : dash), allowPositionals: true, options: { concurrency: { type: 'string', default: '1' }, coverage: { type: 'string' }, grep: { type: 'string' }, 'no-children': { type: 'boolean' } } });
const files = [...positionals, ...(dash < 0 ? [] : process.argv.slice(dash + 1))];
const greps = process.env.PROCTOR_GREPS ? JSON.parse(readFileSync(process.env.PROCTOR_GREPS, 'utf8')) : undefined;
const grepOf = (file) => (greps && Object.hasOwn(greps, file) ? (greps[file] ?? undefined) : a.grep);
const K = Math.max(1, Number(a.concurrency) || 1);
const cov = a.coverage ? resolve(a.coverage) : undefined;
if (cov) mkdirSync(cov, { recursive: true });
const reporter = fileURLToPath(new URL('./node-test-reporter.mjs', import.meta.url));
const hook = new URL('./node-each-hook.mjs', import.meta.url).href;
// node 23 dropped the experimental prefix
const isolation = process.allowedNodeEnvironmentFlags.has('--test-isolation') ? '--test-isolation=none' : '--experimental-test-isolation=none';
const work = cov ? mkdtempSync(join(process.env.PROCTOR_TMP ?? tmpdir(), 'proctor-node-each-')) : undefined;
// an outer coverage this runs under: the test processes' children's go there too
const outer = cov ? process.env.NODE_V8_COVERAGE : undefined;
// and their reads (src/node-reads-hook.cjs): an outer node-each's chunk
const outerReads = cov ? process.env.PROCTOR_EACH_READS : undefined;
// the TAP's cases, for the coverage's names: from dist/ when it was built from this src/results.ts (by
// content, as scripts/build.mjs and bin/ppr.mjs see it: dist/.sources.json), since node strips a .ts
// file's types only after loading a stripper (~50ms), and not at all under node_modules (the package
// installed: its files' times are when they were unpacked, a .ts one's after its .js one's)
const parseAll = cov || a.grep || greps ? await (async () => {
  const js = fileURLToPath(new URL('../dist/results.js', import.meta.url));
  const ts = fileURLToPath(new URL('./results.ts', import.meta.url));
  const built = (() => {
    try {
      const stamps = JSON.parse(readFileSync(fileURLToPath(new URL('../dist/.sources.json', import.meta.url)), 'utf8'));
      return existsSync(js) && stamps['results.ts'] === createHash('sha1').update(readFileSync(ts)).digest('hex');
    } catch {
      return false;
    }
  })();
  return (await import(built ? js : ts)).parseAll;
})() : undefined;

let points = 0;
let failed = false;
process.stdout.write('TAP version 14\n');
// a process's stream, as one: no header, no plan, no counts; its top-level points numbered on
const emit = (out) => {
  const keep = out.split('\n').filter((l) => l && !l.startsWith('TAP version') && !/^1\.\.\d+$/.test(l) && !/^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(l));
  const text = keep.map((l) => l.replace(/^(not ok|ok) \d+ /, (_, ok) => `${ok} ${++points} `)).join('\n');
  if (text) process.stdout.write(`${text}\n`);
};

/** the files chunks' tests read, and the processes they started */
const readsOf = (chunks) => [...new Set(chunks.flatMap((k) => [...(k.reads ?? []), ...(k.kidReads ?? [])]))];

/** each case's chunks (src/node-each-hook.mjs): its own and its parents', those beside it, the file's load and end */
function perCase(log, cases) {
  const out = [];
  for (const c of cases) {
    const key = c.name.join(' > ');
    if (!log.chunks.some((k) => k.at === 'test' && k.test === key)) continue; // its hooks did not run (skipped)
    const mine = new Set(c.name.map((_, i) => c.name.slice(0, i + 1).join(' > ')));
    const own = log.chunks.filter((k) => k.at === 'import' || k.at === 'end' || (k.at === 'test' && mine.has(k.test)) || (k.at === 'between' && (mine.has(k.prev) || mine.has(k.next))));
    out.push({ name: c.name, ms: c.ms, result: own.flatMap((k) => k.result), reads: readsOf(own), kids: own.flatMap((k) => k.kidRecords ?? []) });
  }
  return out;
}

/** the names of a grep as grepOf writes it (src/affected.ts): its alternatives, unescaped */
function namesOf(re) {
  const out = [''];
  for (let i = 0; i < re.length; i++) {
    if (re[i] === '\\') out[out.length - 1] += re[++i] ?? '';
    else if (re[i] === '|') out.push('');
    else out[out.length - 1] += re[i];
  }
  return out.filter(Boolean);
}
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * the parents to run again in a file: of each name of the grep none of whose tests ran (ran: the full
 * names that did), its leading words that the file has as a string literal ('a b', "a b", `a b`), none
 * that ran (then its subtests did)
 */
function parentsToRun(file, names, ran) {
  const done = (x) => [...ran].some((f) => f === x || f.startsWith(`${x} `));
  const missing = names.filter((x) => !done(x));
  if (!missing.length) return [];
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = new Set();
  for (const x of missing)
    for (let k = x.indexOf(' '); k > 0; k = x.indexOf(' ', k + 1)) {
      const p = x.slice(0, k);
      if (!done(p) && ['\'', '"', '`'].some((q) => text.includes(`${q}${p}${q}`))) out.add(p);
    }
  return [...out];
}

const ran = (x) => x.url.startsWith('file:') && !x.url.includes('/node_modules/') && x.functions.some((f) => f.ranges.some((r) => r.count > 0));
/**
 * node's coverage of the processes a chunk's tests started: per process, its scripts that ran and their
 * maps; the files they read (src/node-reads-hook.cjs); the files of each
 */
function kidsOf(dir) {
  const records = [];
  const names = existsSync(dir) ? readdirSync(dir).sort() : [];
  const files = names.filter((f) => f.endsWith('.json')).map((f) => join(dir, f));
  const readFiles = names.filter((f) => /^reads-.*\.txt$/.test(f)).map((f) => join(dir, f));
  const reads = [];
  for (const f of readFiles)
    for (const l of readFileSync(f, 'utf8').split('\n')) {
      try {
        if (l) reads.push(JSON.parse(l));
      } catch {
        // a line cut short (its process killed as it wrote)
      }
    }
  for (const f of files) {
    let j;
    try {
      j = JSON.parse(readFileSync(f, 'utf8'));
    } catch {
      continue; // one cut short (its process killed as it wrote)
    }
    const result = (j.result ?? []).filter(ran);
    const maps = j['source-map-cache'] ?? {};
    if (result.length) records.push({ result, maps: Object.fromEntries(result.filter((x) => maps[x.url]).map((x) => [x.url, maps[x.url]])) });
  }
  return { records, reads, files, readFiles };
}

let n = 0;
// the scripts whose generated text a file has (the first one each is in)
const given = new Set();
async function run(file, i) {
  const grep = grepOf(file);
  const first = await once(file, `${i}`, grep);
  if (!grep) return;
  const again = parentsToRun(file, namesOf(grep), new Set(first.map((c) => c.name.join(' '))));
  if (again.length) await once(file, `${i}-parents`, again.map((p) => `^${escape(p)}$`).join('|'));
}

/** one process of the file (with this name pattern): its stream emitted, its cases' coverage written; its cases */
async function once(file, id, pattern) {
  const log = work ? join(work, `${id}.json`) : undefined;
  // not a child of a node --test this runs under (which would take its reporter over)
  const { NODE_TEST_CONTEXT: _, PROCTOR_GREPS: _g, ...env } = process.env;
  const args = [...(log ? ['--import', hook] : []), '--test', isolation, `--test-reporter=${reporter}`, ...(pattern ? [`--test-name-pattern=${pattern}`] : []), file];
  const p = spawn(process.execPath, args, { env: { ...env, ...(log ? { PROCTOR_EACH_OUT: log, ...(a['no-children'] ? { PROCTOR_EACH_CHILDREN: '0' } : {}) } : {}) }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  const code = await new Promise((r) => p.on('close', r));
  if (code !== 0) failed = true;
  const cases = parseAll ? parseAll('tap', out, '') : [];
  if (log && existsSync(log)) {
    const l = JSON.parse(readFileSync(log, 'utf8'));
    // with the maps of its scripts (src/node-each-hook.mjs)
    const maps = l['source-map-cache'] ?? {};
    const texts = l.texts ?? {};
    // the chunks' children's coverage
    const kidFiles = [];
    const kidReadFiles = [];
    for (const k of l.chunks) {
      if (k.kids === undefined) continue;
      const { records, reads, files, readFiles } = kidsOf(join(`${log}.kids`, k.kids));
      k.kidRecords = records;
      k.kidReads = reads;
      kidFiles.push(...files);
      kidReadFiles.push(...readFiles);
    }
    const write = (j, kids) => {
      const mine = Object.fromEntries(j.result.filter((x) => maps[x.url]).map((x) => [x.url, maps[x.url]]));
      const result = j.result.map((x) => {
        if (texts[x.url] === undefined || given.has(x.url)) return x;
        given.add(x.url);
        return { ...x, source: texts[x.url] };
      });
      const cache = Object.assign({}, ...kids.map((r) => r.maps), mine);
      const rec = { ...j, result: [...result, ...kids.flatMap((r) => r.result)] };
      writeFileSync(join(cov, `${String(++n).padStart(6, '0')}.json`), JSON.stringify(Object.keys(cache).length ? { ...rec, 'source-map-cache': cache } : rec));
    };
    if (!cases.length) {
      // no test ran: nothing to keep
    } else if (l.overlap) write({ result: l.chunks.flatMap((k) => k.result), reads: readsOf(l.chunks) }, l.chunks.flatMap((k) => k.kidRecords ?? []));
    else for (const c of perCase(l, cases)) write({ result: c.result, reads: c.reads, test: { file, name: c.name, ms: c.ms } }, c.kids);
    const move = (f, to) => {
      try {
        renameSync(f, to);
      } catch {
        copyFileSync(f, to);
      }
    };
    if (outer) {
      mkdirSync(outer, { recursive: true });
      kidFiles.forEach((f, i) => move(f, join(outer, `coverage-${process.pid}-${id}-${i}-kid.json`)));
    }
    if (outerReads && kidReadFiles.length) {
      try {
        mkdirSync(outerReads);
      } catch {
        // there (or its parent gone: the outer file ended)
      }
      for (const f of kidReadFiles) {
        try {
          move(f, join(outerReads, basename(f)));
        } catch {
          // the outer file ended
        }
      }
    }
    // read: the disk they took back (a file's children can write hundreds of MB)
    rmSync(`${log}.kids`, { recursive: true, force: true });
  }
  emit(out);
  return cases;
}

const queue = files.map((f, i) => [f, i]);
await Promise.all(Array.from({ length: Math.min(K, queue.length) }, async () => {
  while (queue.length) await run(...queue.shift());
}));
if (work) rmSync(work, { recursive: true, force: true });
process.stdout.write(`1..${points}\n`);
process.exit(failed ? 1 : 0);
