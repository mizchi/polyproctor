// What the watch (src/flaky.ts, triageOf) costs, and how often it cries wolf, when a change that
// does not touch a quarantined flaky test lands: new sources, the same flake. probes/flaky-sim.ts
// runs it on real runs, but there the flakes seldom failed on new code; this replays it many times,
// offline, from each flaky test's real history (a results DB the simulation left) and its true
// failure rate (fixtures/flaky/truth.json).
//
// One episode: runs on the new code, each attempt failing with the true rate and a reason the test
// has failed with, the triage deciding as in a real run (retry, excuse, or fail), until the test
// passes once on the new code (it is known code from then on), the watch fails it (a false alarm),
// or 20 runs. Then, for comparison, a real break on the new code (every attempt fails), with the
// flake's reason and with a new one: how many attempts and runs until the watch fails it.
//
//   node probes/watch-mc.ts [--db .pts/flaky-sim/quarantine.db] [--episodes 100000] [--seed 1]
//     writes results/watch-mc-<date>.{json,md}

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { WatchProfile } from '../src/flaky.ts';
import { DEFAULT_WATCH, profileOf, triageOf } from '../src/flaky.ts';
import { failureCluster, ResultDb } from '../src/resultdb.ts';
import type { TestCase } from '../src/results.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { values: a } = parseArgs({
  options: { db: { type: 'string', default: join(root, '.pts/flaky-sim/quarantine.db') }, episodes: { type: 'string', default: '100000' }, seed: { type: 'string', default: '1' } },
});
const EPISODES = Number(a.episodes);
const date = new Date().toISOString().slice(0, 10);
const truth = JSON.parse(readFileSync(join(root, 'fixtures/flaky/truth.json'), 'utf8')) as { flaky: Record<string, { p: number; until?: string }> };

// mulberry32: the same episodes on every run
let seed = Number(a.seed) >>> 0;
const random = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const NEW = 'new-sources';
const KEY = 'k';
/** the triage of one run on the new code, with the failures earlier runs on it left */
const triage = (p: WatchProfile, before: string[]) => triageOf(new Map([[KEY, { ...p, failedOn: new Map([[NEW, before]]) }]]), { key: () => KEY, sources: () => NEW });
const failure = (message: string, attempt: number): TestCase => ({ suite: 's', file: 'f', name: ['t'], status: 'failed', message, attempt });

interface Episode {
  outcome: 'passed' | 'false alarm' | 'still failing';
  attempts: number;
  runs: number;
  inconclusive: number;
}
/** runs on the new code until the test passes on it, the watch fails it, or 20 runs; fail: the chance an attempt fails */
function episode(p: WatchProfile, reason: string, fail: number): Episode {
  const cluster = failureCluster(reason).id;
  const before: string[] = [];
  let attempts = 0;
  let inconclusive = 0;
  for (let run = 1; run <= 20; run++) {
    const t = triage(p, [...before]);
    const now: TestCase[] = [];
    for (;;) {
      attempts++;
      if (random() >= fail) return { outcome: 'passed', attempts, runs: run, inconclusive };
      now.push(failure(reason, now.length));
      const d = t(now.at(-1)!, now);
      if (d === 'retry') continue;
      if (d && 'fail' in d) return { outcome: 'false alarm', attempts, runs: run, inconclusive };
      break;
    }
    inconclusive++;
    before.push(...now.map(() => cluster));
  }
  return { outcome: 'still failing', attempts, runs: 20, inconclusive };
}

const db = new ResultDb(a.db);
const reasonOf = db.db.prepare("SELECT failure_reason AS r, failure_cluster AS c, count(*) AS n FROM results WHERE test_id = ? AND status = 'FAILED' GROUP BY failure_cluster ORDER BY n DESC");
const vhOf = db.db.prepare('SELECT variant_hash AS h FROM tests WHERE test_id = ?');
const rows: Record<string, unknown>[] = [];
for (const [id, f] of Object.entries(truth.flaky)) {
  if (f.until) continue; // fixed during the simulation
  const vh = (vhOf.get(id) as { h: string } | undefined)?.h;
  if (!vh) continue;
  const p = profileOf(db, id, vh, 0);
  // its most common reason that it has failed with on code it passed on
  const known = (reasonOf.all(id) as { r: string; c: string }[]).find((x) => p.clusters.has(x.c));
  if (!known) continue;
  const eps = Array.from({ length: EPISODES }, () => episode(p, known.r, f.p));
  const failing = eps.filter((e) => e.attempts > 1 || e.outcome !== 'passed');
  // a real break: every attempt fails
  const broken = (reason: string) => {
    const e = episode(p, reason, 1);
    return e.outcome === 'false alarm' ? { attempts: e.attempts, runs: e.runs } : null;
  };
  rows.push({
    test: id,
    p: f.p,
    history: `${p.failed}/${p.attempts}`,
    pFlake: +p.pFlake.toFixed(3),
    pNovel: +Math.min(p.pNovel, p.pFlake).toFixed(3),
    falseAlarm: eps.filter((e) => e.outcome === 'false alarm').length / EPISODES,
    // the watch's cost: every attempt after the first is one the quarantine without the watch would not make
    extraAttempts: +(eps.reduce((s, e) => s + e.attempts - e.runs, 0) / EPISODES).toFixed(3),
    extraAttemptsWhenFailing: failing.length ? +(failing.reduce((s, e) => s + e.attempts - e.runs, 0) / failing.length).toFixed(2) : 0,
    inconclusiveRuns: +(eps.reduce((s, e) => s + e.inconclusive, 0) / EPISODES).toFixed(4),
    breakSameReason: broken(known.r),
    breakNewReason: broken('Error: a reason it has not failed with'),
  });
}
db.close();

const out = join(root, `results/watch-mc-${date}`);
const summary = { date, db: a.db, episodes: EPISODES, policy: DEFAULT_WATCH, rows };
writeFileSync(`${out}.json`, JSON.stringify(summary, null, 2) + '\n');
const short = (id: string) => id.replace(/^flaky-/, '').replace(/:\/\/.*#/, ': ');
type Row = { test: string; p: number; history: string; pFlake: number; pNovel: number; falseAlarm: number; extraAttempts: number; extraAttemptsWhenFailing: number; inconclusiveRuns: number; breakSameReason: { attempts: number; runs: number } | null; breakNewReason: { attempts: number; runs: number } | null };
const brk = (b: Row['breakSameReason']) => (b ? `${b.attempts} attempts, run ${b.runs}` : 'not in 20 runs');
const md = [
  `# watch-mc ${date}`,
  '',
  `${EPISODES} episodes per test: a change that does not touch the test lands while it is quarantined. Histories from ${a.db.replace(root + '/', '')}; alpha ${DEFAULT_WATCH.alpha}, up to ${DEFAULT_WATCH.maxAttempts} attempts a run.`,
  '',
  '| test | true p | failed / attempts on known code | flake bound | new-reason bound | false alarms per episode | extra attempts per episode | extra attempts when its first attempt failed | inconclusive runs per episode | a break, same reason | a break, new reason |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|',
  ...(rows as Row[]).map(
    (r) =>
      `| ${short(r.test)} | ${r.p} | ${r.history} | ${r.pFlake} | ${r.pNovel} | ${r.falseAlarm.toExponential(1)} | ${r.extraAttempts} | ${r.extraAttemptsWhenFailing} | ${r.inconclusiveRuns} | ${brk(r.breakSameReason)} | ${brk(r.breakNewReason)} |`,
  ),
];
writeFileSync(`${out}.md`, md.join('\n') + '\n');
console.log(md.join('\n'));
