// What the watch (src/flaky.ts, triageOf) costs, and how often it cries wolf, when a change that
// does not touch a quarantined flaky test lands: new sources, the same flake. probes/flaky-sim.ts
// runs it on real runs, but there the flakes seldom failed on new code; this replays it many times,
// offline.
//
// One episode of a test: runs on the new code, each attempt failing with the true rate and a reason
// the test has failed with, the triage deciding as in a real run (retry, excuse, or fail), until the
// test passes once on the new code (it is known code from then on), the watch fails it (a false
// alarm), or 20 runs. And, for comparison, a real break on the new code (every attempt fails), with
// the flake's reason and with a new one: how many attempts until the watch fails it.
//
// 1. The flaky tests of fixtures/flaky, from their real histories (a results DB the simulation left)
//    and their true rates (truth.json), with the run's alpha split over them (Bonferroni) and not.
// 2. A family of m quarantined flakes (rates 0.1 to 0.5, 30 verdicts of history each, drawn anew in
//    each episode) that one change touches all at once: the chance that the run fails by a false
//    alarm of any of them, the attempts the watch adds, and how long a real break of one takes.
//
//   node probes/watch-mc.ts [--db .proctor/flaky-sim/quarantine.db] [--episodes 100000] [--family-episodes 10000] [--seed 1]
//     writes results/watch-mc-<date>.{json,md}

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { WatchPolicy, WatchProfile } from '../src/flaky.ts';
import { alphaOf, DEFAULT_WATCH, profileOf, triageOf, wilsonUpper } from '../src/flaky.ts';
import { failureCluster, ResultDb } from '../src/resultdb.ts';
import type { TestCase } from '../src/results.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { values: a } = parseArgs({
  options: {
    db: { type: 'string', default: join(root, '.proctor/flaky-sim/quarantine.db') },
    episodes: { type: 'string', default: '100000' },
    'family-episodes': { type: 'string', default: '10000' },
    seed: { type: 'string', default: '1' },
  },
});
const EPISODES = Number(a.episodes);
const FAMILY_EPISODES = Number(a['family-episodes']);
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

// the watch per run (19, 20): up to 6 attempts a run (the default is now over all runs: probes/watch-online-mc.ts)
const RUN: WatchPolicy = { ...DEFAULT_WATCH, correction: 'bonferroni', maxAttempts: 6 };
const POLICIES: Record<string, WatchPolicy> = { bonferroni: RUN, none: { ...RUN, correction: 'none' } };
const NEW = 'new-sources';
const KEY = 'k';
/** the triage of one run on the new code, with the failures earlier runs on it left; family: the quarantined tests alpha is split over */
const triage = (p: WatchProfile, before: string[], policy: WatchPolicy, family: number) =>
  triageOf(new Map([[KEY, { ...p, failedOn: new Map([[NEW, before]]) }]]), { key: () => KEY, sources: () => NEW, policy, family });
const failure = (message: string, attempt: number): TestCase => ({ suite: 's', file: 'f', name: ['t'], status: 'failed', message, attempt });

interface Episode {
  outcome: 'passed' | 'false alarm' | 'still failing';
  attempts: number;
  runs: number;
  inconclusive: number;
}
/** runs on the new code until the test passes on it, the watch fails it, or 20 runs; fail: the chance an attempt fails */
function episode(p: WatchProfile, reason: string, fail: number, policy: WatchPolicy, family: number): Episode {
  const cluster = failureCluster(reason).id;
  const before: string[] = [];
  let attempts = 0;
  let inconclusive = 0;
  for (let run = 1; run <= 20; run++) {
    const t = triage(p, [...before], policy, family);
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
/** a real break: every attempt fails; the attempts and runs until the watch fails it */
const caught = (p: WatchProfile, reason: string, policy: WatchPolicy, family: number) => {
  const e = episode(p, reason, 1, policy, family);
  return e.outcome === 'false alarm' ? { attempts: e.attempts, runs: e.runs } : null;
};
const NEW_REASON = 'Error: a reason it has not failed with';

// ---- 1. the flaky tests of fixtures/flaky

const db = new ResultDb(a.db);
const reasonOf = db.db.prepare("SELECT failure_reason AS r, failure_cluster AS c, count(*) AS n FROM results WHERE test_id = ? AND status = 'FAILED' GROUP BY failure_cluster ORDER BY n DESC");
const vhOf = db.db.prepare('SELECT variant_hash AS h FROM tests WHERE test_id = ?');
const tests: { id: string; p: number; profile: WatchProfile; reason: string }[] = [];
for (const [id, f] of Object.entries(truth.flaky)) {
  if (f.until) continue; // fixed during the simulation
  const vh = (vhOf.get(id) as { h: string } | undefined)?.h;
  if (!vh) continue;
  const profile = profileOf(db, id, vh, 0);
  // its most common reason that it has failed with on code it passed on
  const known = (reasonOf.all(id) as { r: string; c: string }[]).find((x) => profile.clusters.has(x.c));
  if (known) tests.push({ id, p: f.p, profile, reason: known.r });
}
db.close();
// the family: these tests, all quarantined at once
const M = tests.length;
const rows = tests.map(({ id, p, profile, reason }) => {
  const per = Object.fromEntries(
    Object.entries(POLICIES).map(([name, policy]) => {
      const eps = Array.from({ length: EPISODES }, () => episode(profile, reason, p, policy, M));
      const failing = eps.filter((e) => e.attempts > 1 || e.outcome !== 'passed');
      return [
        name,
        {
          falseAlarm: eps.filter((e) => e.outcome === 'false alarm').length / EPISODES,
          // the watch's cost: every attempt after a run's first is one the quarantine without the watch would not make
          extraAttempts: +(eps.reduce((s, e) => s + e.attempts - e.runs, 0) / EPISODES).toFixed(3),
          extraAttemptsWhenFailing: failing.length ? +(failing.reduce((s, e) => s + e.attempts - e.runs, 0) / failing.length).toFixed(2) : 0,
          inconclusiveRuns: +(eps.reduce((s, e) => s + e.inconclusive, 0) / EPISODES).toFixed(4),
          breakSameReason: caught(profile, reason, policy, M),
          breakNewReason: caught(profile, NEW_REASON, policy, M),
        },
      ];
    }),
  );
  return {
    test: id,
    p,
    history: `${profile.failed}/${profile.attempts}`,
    pFlake: +profile.pFlake.toFixed(3),
    pNovel: +Math.min(profile.pNovel, profile.pFlake).toFixed(3),
    ...per,
  } as { test: string; p: number; history: string; pFlake: number; pNovel: number } & Record<string, PerPolicy>;
});
type PerPolicy = { falseAlarm: number; extraAttempts: number; extraAttemptsWhenFailing: number; inconclusiveRuns: number; breakSameReason: { attempts: number; runs: number } | null; breakNewReason: { attempts: number; runs: number } | null };
// a change that touches all of them: the chance some false alarm fails the run (the episodes are independent)
const familyWise = Object.fromEntries(Object.keys(POLICIES).map((name) => [name, 1 - rows.reduce((q, r) => q * (1 - r[name].falseAlarm), 1)]));

// ---- 2. a family of m quarantined flakes

const RATES = [0.1, 0.15, 0.25, 0.3, 0.5];
const REASON = 'Error: the flake';
const CLUSTER = failureCluster(REASON).id;
/** a quarantined flake's profile from 30 verdicts of one attempt each (quarantined: not retried) at rate p */
function drawProfile(p: number): WatchProfile {
  let failed = 0;
  for (let i = 0; i < DEFAULT_WATCH.window; i++) if (random() < p) failed++;
  const n = DEFAULT_WATCH.window;
  return {
    testId: 't',
    variantHash: 'v',
    since: 0,
    attempts: n,
    failed,
    pFlake: wilsonUpper(failed, n, DEFAULT_WATCH.z),
    clusters: new Set([CLUSTER]),
    pNovel: wilsonUpper(1, n, DEFAULT_WATCH.z),
    passedOn: new Set(['old']),
    failedOn: new Map(),
  };
}
const family = [1, 10, 50, 200].flatMap((m) =>
  Object.entries(POLICIES).map(([name, policy]) => {
    let alarms = 0;
    let extra = 0;
    for (let e = 0; e < FAMILY_EPISODES; e++) {
      let any = false;
      for (let i = 0; i < m; i++) {
        const ep = episode(drawProfile(RATES[i % RATES.length]), REASON, RATES[i % RATES.length], policy, m);
        if (ep.outcome === 'false alarm') any = true;
        extra += ep.attempts - ep.runs;
      }
      if (any) alarms++;
    }
    // a real break of one of them, a flake at 0.3: attempts until the watch fails it, over histories drawn anew
    const breaks = (reason: string) => {
      const xs = Array.from({ length: 2000 }, () => caught(drawProfile(0.3), reason, policy, m)?.attempts ?? Infinity).sort((x, y) => x - y);
      return { median: xs[xs.length >> 1], p90: xs[Math.floor(xs.length * 0.9)], notIn20Runs: xs.filter((x) => x === Infinity).length / xs.length };
    };
    return { m, correction: name, alphaPerTest: alphaOf(policy, m), runFailedByFalseAlarm: alarms / FAMILY_EPISODES, extraAttemptsPerChange: +(extra / FAMILY_EPISODES).toFixed(2), breakSameReason: breaks(REASON), breakNewReason: breaks(NEW_REASON) };
  }),
);

// ---- output

const out = join(root, `results/watch-mc-${date}`);
writeFileSync(`${out}.json`, JSON.stringify({ date, db: a.db, episodes: EPISODES, familyEpisodes: FAMILY_EPISODES, policy: RUN, rows, familyWise, family }, null, 2) + '\n');
const short = (id: string) => id.replace(/^flaky-/, '').replace(/:\/\/.*#/, ': ');
const brk = (b: { attempts: number; runs: number } | null) => (b ? `${b.attempts} (run ${b.runs})` : 'not in 20 runs');
const md = [
  `# watch-mc ${date}`,
  '',
  `## 1. The flaky tests of fixtures/flaky`,
  '',
  `${EPISODES} episodes per test and correction: a change that does not touch the test lands while it is quarantined. Histories from ${a.db.replace(root + '/', '')}. The run's alpha ${DEFAULT_WATCH.alpha}, split over the ${M} tests (bonferroni: ${alphaOf(RUN, M).toExponential(1)} each) or for each (none); up to ${RUN.maxAttempts} attempts a run.`,
  '',
  '| test | true p | failed / attempts on known code | flake bound | new-reason bound | correction | false alarms per change | extra attempts per change | when its first attempt failed | inconclusive runs per change | a break, same reason: attempts | a break, new reason |',
  '|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|---|',
  ...rows.flatMap((r) =>
    Object.keys(POLICIES).map((name) => {
      const x = r[name];
      return `| ${short(r.test)} | ${r.p} | ${r.history} | ${r.pFlake} | ${r.pNovel} | ${name} | ${x.falseAlarm.toExponential(1)} | ${x.extraAttempts} | ${x.extraAttemptsWhenFailing} | ${x.inconclusiveRuns} | ${brk(x.breakSameReason)} | ${brk(x.breakNewReason)} |`;
    }),
  ),
  '',
  `A change that touches all ${M}: the run fails by some false alarm with ${Object.entries(familyWise)
    .map(([k, v]) => `${v.toExponential(1)} (${k})`)
    .join(', ')}.`,
  '',
  '## 2. A family of m quarantined flakes',
  '',
  `${FAMILY_EPISODES} changes per row, each touching all m flakes (rates ${RATES.join(', ')} in turn; 30 verdicts of history each, drawn anew). A break: one flake at 0.3 breaks for real, 2000 histories; attempts until the watch fails it (it carries them from run to run).`,
  '',
  '| m | correction | alpha per test | runs failed by a false alarm | extra attempts per change | a break, same reason: attempts (median, p90) | a break, new reason |',
  '|---:|---|---:|---:|---:|---|---|',
  ...family.map(
    (f) =>
      `| ${f.m} | ${f.correction} | ${f.alphaPerTest.toExponential(1)} | ${f.runFailedByFalseAlarm.toFixed(4)} | ${f.extraAttemptsPerChange} | ${f.breakSameReason.median}, ${f.breakSameReason.p90} | ${f.breakNewReason.median}, ${f.breakNewReason.p90} |`,
  ),
];
writeFileSync(`${out}.md`, md.join('\n') + '\n');
console.log(md.join('\n'));
