// Flaky tests from the results database (src/resultdb.ts), the way Google and Chromium's LUCI
// Analysis look at them (notes/flaky-tests.md):
//
// - Evidence. A verdict is flaky evidence when the same code both passed and failed: a FLAKY verdict
//   (it failed, then passed on proctor's retry, in one run), or a failure (FAILED, EXONERATED) whose
//   sources digest has a pass elsewhere in the history (LUCI's flaky source verdict, across runs).
//   A failure on code that never passed (a real break) is not evidence, however often it repeats.
// - Quarantine, with hysteresis (LUCI's activation and deactivation thresholds): in when the last
//   `window` verdicts hold `activate` pieces of evidence (LUCI's suggested flake_threshold is 2,
//   Chromium uses 3); out after `deactivate` passes in a row, and back in only on new evidence (what
//   was counted before the release does not count again). A quarantined test still runs, and
//   its failure is exonerated: it does not fail the run, and it is not retried (Google: off the
//   critical path).
// - The watch on a quarantined test (triageOf): a quarantine must not hide a real break. A failure
//   on code the test has passed on, with a reason it has failed with before, is the flake: excused.
//   One on code it has not passed on (the sources changed), or with a new reason (a failure cluster
//   it has not failed with), is retried, past the suite's retries, until it passes (the flake) or
//   until its failed attempts in a row are too many for the flake: the product of p over them is
//   below alpha, p the chance per attempt that the flake fails that way (one-sided upper bounds,
//   Wilson, over its attempts on code it passed on): with a reason it has failed with, its failure
//   rate in its last 30 verdicts (older code may not have had the flake); with a new one, the rate
//   at which new reasons came up over all of them (each it knows was new once). The
//   attempts are this run's and earlier runs' on the same sources. Then it is a break: it fails the
//   run, with a note. Up to maxAttempts, else excused, and the next run on the same code starts from
//   the failures counted so far. alpha is the run's: the chance that any of its m quarantined tests
//   fails it by a false alarm, so each is held to alpha / m (Bonferroni; it holds whichever of them
//   fail, and needs no other test's result, so it can be decided while a test is being retried).
// - The watch over many runs (correction 'spend' or 'lond'): alpha per run lets false alarms add up,
//   up to N alpha in N runs. Instead each watch (a quarantined test failing on code it has not passed
//   on, or with a new reason) takes the next slot t of one stream over all runs, and its level is fixed
//   when it opens: alpha gamma_t (alpha-spending: the chance of any false alarm ever is alpha at most)
//   or alpha gamma_t (D + 1), D the breaks alarmed before it (LOND, Javanmard and Montanari; e-LOND,
//   Xu and Ramdas: the expected share of false alarms among all alarms is alpha at most, whatever the
//   tests' dependence). gamma sums to 1 (Javanmard and Montanari's sequence). The failed attempt that
//   opens a watch does not count: it picked the watch (1 / p of the attempts after it is the
//   e-value). A watch on code the test has not passed on carries over to the next run on that code,
//   with its slot and level (the results database keeps the stream, src/resultdb.ts). One that
//   raised an alarm there stays: a failure on that code fails the run at once, with no new watch (the
//   break is known), until the test passes on it.
// - The watch over an operating period (policy.period, in runs): gamma spends only 31% of alpha by
//   the 1000th watch, keeping the rest for ever after. With a period, its alpha accrues instead: 10%
//   at once, the rest by 1 / N a run over its N runs; each watch takes half of what has accrued and is
//   not spent yet. That comes to an even share for each watch the period turns out to have, whatever
//   their rate, and the period's alpha is all but spent at its end. The share depends on the past
//   only and the shares of a period sum to 1 at most, so spending and LOND hold for each period (D:
//   the period's alarms); a new period starts with alpha again.
// - A period of time (policy.span: 90 days, 3 calendar months, ...) instead of runs: its alpha accrues
//   by the time gone by, 10% at its start and the rest evenly to its end, and the run's time (when it
//   starts) says which period it is in. However many runs a quarter has, it spends one alpha: a
//   period of runs guessed from the usual traffic spends two in a quarter with twice the runs, and
//   leaves a quiet quarter part of one. The share still depends on the past only (and the run's
//   clock, which a wrong clock cannot push past the period's 1: a run takes half of what accrued by
//   its time and is not spent), so the bounds hold for each period of time as they do for runs.
// - Runs at once (CI runs of pull requests, each with a copy of the results database): each would
//   take the same slots and the same share of a period, and spend them twice. Lanes (lane i of L)
//   keep them apart: lane i takes the slots t = i mod L only and 1 / L of a period's alpha, and goes
//   on only with its own watches; runs that may run at once take different lanes, the runs of a lane
//   one after another. Merging the databases (mergeWatches) finds what was spent twice all the same:
//   another watch on a slot (it moves to a free slot) or a watch two runs went on with at once (each
//   went on after an invocation the other has not seen), and pays it back with the slots after
//   (debts, gamma of them at least the share spent twice) or out of the period.
// - D counts breaks, not watches: alarms on the same test, variant and code (sources digest) are one
//   break, however many lanes or runs at once each raised one. Counting every alarm row would add L
//   to D for one break that L lanes found, and with it every later watch's level: the share of false
//   alarms among the watches stays within alpha, but among the breaks it need not. A D that is no
//   larger keeps e-LOND's bound (a watch that alarms is among R >= D + 1 alarms), and with D the
//   breaks it holds for breaks too (the first alarm of a break is among R >= D + 1 breaks).
// - Lanes from the CI's run sequence (ciLaneOf): run n takes lane (n - 1) mod W + 1 of W, so runs
//   close in the sequence, the ones that run at once, take different lanes. Each run records the
//   runs before it its copy did not have (unseen); one of them that is in the database now ran at
//   once with it. W is the fewest lanes under which the recent runs would have shared a lane with
//   such a run at most a few times (what the merge then pays back): more lanes than that only cost
//   (each lane opens its own watch on a break, and has 1 / W of a period).
// - Changepoints: the rate of runs with an unexpected result along the test's history, split by
//   Bayesian binary segmentation (LUCI's changepoint analysis: Beta-binomial marginal likelihood,
//   prior Beta(0.3, 0.5), a split kept when the gain + ln(1e-4) > 0, then each side again). The prior
//   leans to rates near 0 and 1, so a break shows after a few runs and a change in flakiness only
//   after many. A segment with flaky evidence is flaky; one where nearly every run fails without any
//   is a break. The invocation at the split, and whether the sources changed there, point at the
//   change that brought it in.
// - Flip rate (Apple): how often the outcome changes from one run to the next, on the same code.
// - Failure clusters (LUCI Analysis): the failure reasons with numbers and hex masked, hashed.

import type { TestCase } from './results.ts';
import type { ResultDb, VerdictRow } from './resultdb.ts';
import { failureCluster } from './resultdb.ts';
import type { Triage } from './verdict.ts';

export interface FlakyPolicy {
  /** verdicts of a test that the evidence is counted over */
  window: number;
  /** evidence in the window that puts a test in quarantine */
  activate: number;
  /** passes in a row that take it out */
  deactivate: number;
}

export const DEFAULT_POLICY: FlakyPolicy = { window: 30, activate: 2, deactivate: 10 };

const UNEXPECTED = new Set(['FAILED', 'FLAKY', 'EXONERATED']);
const FAILING = new Set(['FAILED', 'EXONERATED']);

export interface Changepoint {
  /** the first verdict of the new segment */
  seq: number;
  invocation: string;
  before: number;
  after: number;
  /** the sources digest changed at this verdict */
  sourcesChanged: boolean;
  /** the verdict at which the online analysis found it */
  foundSeq: number;
}

export interface Segment {
  fromSeq: number;
  toSeq: number;
  runs: number;
  /** runs with an unexpected result (failed, flaky, exonerated) */
  unexpected: number;
  /** of those, flaky evidence */
  evidence: number;
  /** failed attempts, of all attempts */
  failed: number;
  attempts: number;
  /** unexpected / runs */
  rate: number;
  /** clean: no unexpected result; flaky: with evidence; broken: nearly every run fails, no evidence; failing: some fail, no evidence */
  kind: 'clean' | 'flaky' | 'broken' | 'failing';
}

export interface TestFlakiness {
  testId: string;
  variantHash: string;
  runs: number;
  verdicts: Record<string, number>;
  /** evidence over the whole history, and in the last window */
  evidence: number;
  windowEvidence: number;
  /** evidence / runs in the window */
  flakeRate: number;
  flipRate: number;
  segments: Segment[];
  changepoints: Changepoint[];
  quarantined: boolean;
  /** when it went in and came out, as verdict sequence numbers */
  quarantineLog: { since: number; released?: number; reason: string }[];
  /** the first verdict at which the history held evidence (as known then) */
  firstEvidenceSeq?: number;
  /** runs in which it was quarantined and the watch took its failures for a break */
  breaks: { seq: number; invocation: string; note: string }[];
}

/** log of the Beta function */
const lbeta = (a: number, b: number) => lgamma(a) + lgamma(b) - lgamma(a + b);
/** Lanczos approximation */
function lgamma(z: number): number {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

const PRIOR_A = 0.3;
const PRIOR_B = 0.5;
const LOG_SPLIT_PRIOR = Math.log(1e-4);

/** Beta-binomial log marginal likelihood of x failures out of n (order free) */
const ll = (x: number, n: number) => lbeta(PRIOR_A + x, PRIOR_B + n - x) - lbeta(PRIOR_A, PRIOR_B);

/** Binary segmentation of a sequence of (unexpected, runs): the start indices of the segments. */
export function segment(xs: { x: number; n: number }[], logSplitPrior = LOG_SPLIT_PRIOR): number[] {
  const cuts: number[] = [];
  const rec = (lo: number, hi: number) => {
    if (hi - lo < 2) return;
    let X = 0;
    let N = 0;
    for (let i = lo; i < hi; i++) {
      X += xs[i].x;
      N += xs[i].n;
    }
    const whole = ll(X, N);
    let best = -Infinity;
    let at = -1;
    let lx = 0;
    let ln = 0;
    for (let i = lo; i < hi - 1; i++) {
      lx += xs[i].x;
      ln += xs[i].n;
      const g = ll(lx, ln) + ll(X - lx, N - ln) - whole;
      if (g > best) {
        best = g;
        at = i + 1;
      }
    }
    if (best + logSplitPrior > 0) {
      cuts.push(at);
      rec(lo, at);
      rec(at, hi);
    }
  };
  rec(0, xs.length);
  return [0, ...cuts.sort((a, b) => a - b)];
}

/**
 * Segmentation as the runs come in (LUCI keeps the changepoints it found and analyses only the
 * history after the last one): after each run, segment the part since the last changepoint. Binary
 * segmentation of a whole history misses a short break in the middle (neither single split pays
 * for itself); online, the break's start is found while it is the latest part. Returns the start
 * indices of the segments and, for each changepoint, the index of the run at which it was found.
 */
export function segmentOnline(xs: { x: number; n: number }[], logSplitPrior = LOG_SPLIT_PRIOR): { starts: number[]; foundAt: number[] } {
  const starts = [0];
  const foundAt: number[] = [];
  let lo = 0;
  for (let i = 2; i <= xs.length; i++) {
    if (i - lo < 2) continue;
    const cuts = segment(xs.slice(lo, i), logSplitPrior).slice(1);
    for (const c of cuts) {
      starts.push(lo + c);
      foundAt.push(i - 1);
    }
    if (cuts.length) lo += cuts[cuts.length - 1];
  }
  return { starts, foundAt };
}

export interface AttemptCounts {
  /** per invocation and test: failed attempts and attempts */
  get(invocation: string, testId: string, vh: string): { x: number; n: number } | undefined;
}

export function attemptCounts(db: ResultDb): AttemptCounts {
  const rows = db.db
    .prepare("SELECT invocation_id, test_id, variant_hash, SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS x, SUM(CASE WHEN status = 'SKIPPED' THEN 0 ELSE 1 END) AS n FROM results GROUP BY invocation_id, test_id, variant_hash")
    .all() as { invocation_id: string; test_id: string; variant_hash: string; x: number; n: number }[];
  const m = new Map(rows.map((r) => [`${r.invocation_id}\u0000${r.test_id}\u0000${r.variant_hash}`, { x: Number(r.x), n: Number(r.n) }]));
  return { get: (i, t, v) => m.get(`${i}\u0000${t}\u0000${v}`) };
}

/**
 * Every test's flakiness from its verdicts, oldest first; the quarantine replayed with the policy
 * over the whole history (deterministic: the same history gives the same quarantine).
 */
export function analyze(verdicts: VerdictRow[], counts: AttemptCounts, policy: FlakyPolicy = DEFAULT_POLICY): TestFlakiness[] {
  const by = new Map<string, VerdictRow[]>();
  for (const v of verdicts) {
    if (v.verdict === 'SKIPPED') continue;
    const k = `${v.test_id}\u0000${v.variant_hash}`;
    by.set(k, [...(by.get(k) ?? []), v]);
  }
  const out: TestFlakiness[] = [];
  for (const vs of by.values()) {
    vs.sort((a, b) => a.seq - b.seq);
    // sources digests under which the test passed (in a verdict of its own: PASSED or FLAKY)
    const passedOn = new Set(vs.filter((v) => (v.verdict === 'PASSED' || v.verdict === 'FLAKY') && v.sources).map((v) => v.sources!));
    // a failure the watch took for a break (a note) is not the flake, whatever code it ran on
    const isEvidence = (v: VerdictRow) => v.verdict === 'FLAKY' || (FAILING.has(v.verdict) && !v.note && !!v.sources && passedOn.has(v.sources));
    const ev = vs.map(isEvidence);
    // quarantine, replayed online: at each verdict, the evidence it knows of then (a failure turns
    // into evidence when its code passes later, in its window)
    const log: TestFlakiness['quarantineLog'] = [];
    let inQ = false;
    let cleanRun = 0;
    // evidence from before a release does not count again: back in only on new evidence
    let floor = 0;
    let firstSeen: number | undefined;
    const passedSoFar = new Set<string>();
    vs.forEach((v, i) => {
      if ((v.verdict === 'PASSED' || v.verdict === 'FLAKY') && v.sources) passedSoFar.add(v.sources);
      const lo = Math.max(0, i - policy.window + 1, floor);
      let inWindow = 0;
      for (let k = lo; k <= i; k++) {
        const w = vs[k];
        if (w.verdict === 'FLAKY' || (FAILING.has(w.verdict) && !w.note && !!w.sources && passedSoFar.has(w.sources))) inWindow++;
      }
      if (inWindow && firstSeen === undefined) firstSeen = v.seq;
      if (inQ) {
        cleanRun = v.verdict === 'PASSED' ? cleanRun + 1 : 0;
        if (cleanRun >= policy.deactivate) {
          inQ = false;
          floor = i + 1;
          log[log.length - 1].released = v.seq;
        }
      } else if (inWindow >= policy.activate) {
        inQ = true;
        cleanRun = 0;
        log.push({ since: v.seq, reason: `${inWindow} flaky verdicts in the last ${i - lo + 1} runs` });
      }
    });
    // segments of the rate of runs with an unexpected result (LUCI: one Bernoulli per run)
    const xs = vs.map((v) => ({ x: UNEXPECTED.has(v.verdict) ? 1 : 0, n: 1 }));
    const tries = vs.map((v) => counts.get(v.invocation_id, v.test_id, v.variant_hash) ?? { x: FAILING.has(v.verdict) ? 1 : 0, n: 1 });
    const { starts, foundAt } = segmentOnline(xs);
    const segments: Segment[] = starts.map((s, j) => {
      const e = j + 1 < starts.length ? starts[j + 1] : xs.length;
      const sum = (a: { x: number; n: number }[], k: 'x' | 'n') => a.slice(s, e).reduce((t, r) => t + r[k], 0);
      const unexpected = sum(xs, 'x');
      const evidence = ev.slice(s, e).filter(Boolean).length;
      const rate = unexpected / (e - s);
      const kind = unexpected === 0 ? 'clean' : evidence ? 'flaky' : rate >= 0.95 ? 'broken' : 'failing';
      return { fromSeq: vs[s].seq, toSeq: vs[e - 1].seq, runs: e - s, unexpected, evidence, failed: sum(tries, 'x'), attempts: sum(tries, 'n'), rate, kind };
    });
    const post = (s: Segment) => (PRIOR_A + s.unexpected) / (PRIOR_A + PRIOR_B + s.runs);
    const changepoints: Changepoint[] = starts.slice(1).map((s, j) => ({
      seq: vs[s].seq,
      invocation: vs[s].invocation_id,
      before: post(segments[j]),
      after: post(segments[j + 1]),
      sourcesChanged: vs[s].sources !== vs[s - 1].sources,
      foundSeq: vs[foundAt[j]].seq,
    }));
    // flip rate on the same code: outcome changes between consecutive runs with equal sources
    let flips = 0;
    let pairs = 0;
    for (let i = 1; i < vs.length; i++) {
      if (vs[i].sources !== vs[i - 1].sources) continue;
      pairs++;
      if (UNEXPECTED.has(vs[i].verdict) !== UNEXPECTED.has(vs[i - 1].verdict)) flips++;
    }
    const lo = Math.max(0, vs.length - policy.window);
    const windowEvidence = ev.slice(lo).filter(Boolean).length;
    const counts0: Record<string, number> = {};
    for (const v of vs) counts0[v.verdict] = (counts0[v.verdict] ?? 0) + 1;
    out.push({
      testId: vs[0].test_id,
      variantHash: vs[0].variant_hash,
      runs: vs.length,
      verdicts: counts0,
      evidence: ev.filter(Boolean).length,
      windowEvidence,
      flakeRate: windowEvidence / Math.max(1, vs.length - lo),
      flipRate: pairs ? flips / pairs : 0,
      segments,
      changepoints,
      quarantined: inQ,
      quarantineLog: log,
      breaks: vs.filter((v) => v.note).map((v) => ({ seq: v.seq, invocation: v.invocation_id, note: v.note! })),
      ...(firstSeen !== undefined ? { firstEvidenceSeq: firstSeen } : {}),
    });
  }
  return out.sort((a, b) => b.flakeRate - a.flakeRate || b.evidence - a.evidence || (a.testId < b.testId ? -1 : 1));
}

/** The quarantine table, rewritten from the analysis (it is derived data). */
export function storeQuarantine(db: ResultDb, tests: TestFlakiness[]): void {
  db.db.exec('BEGIN');
  try {
    db.db.exec('DELETE FROM quarantine');
    const ins = db.db.prepare('INSERT INTO quarantine (test_id, variant_hash, since_seq, since_at, reason, released_seq, released_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const t of tests) for (const q of t.quarantineLog) ins.run(t.testId, t.variantHash, q.since, Date.now(), q.reason, q.released ?? null, q.released !== undefined ? Date.now() : null);
    db.db.exec('COMMIT');
  } catch (e) {
    db.db.exec('ROLLBACK');
    throw e;
  }
}

export interface Cluster {
  id: string;
  pattern: string;
  failures: number;
  tests: string[];
  example: string;
}

/** Failed attempts grouped by their masked reason, largest first. */
export function clusters(db: ResultDb): Cluster[] {
  const m = new Map<string, Cluster>();
  for (const f of db.failures()) {
    const c = failureCluster(f.failure_reason);
    const x = m.get(c.id) ?? { id: c.id, pattern: c.pattern, failures: 0, tests: [], example: f.failure_reason };
    x.failures++;
    if (!x.tests.includes(f.test_id)) x.tests.push(f.test_id);
    m.set(c.id, x);
  }
  return [...m.values()].sort((a, b) => b.failures - a.failures);
}

/** A text report: the flaky and broken tests, their changepoints, the quarantine, the clusters. */
export function flakyReport(tests: TestFlakiness[], cs: Cluster[]): string {
  const out: string[] = [];
  const shown = tests.filter((t) => t.evidence || t.breaks.length || t.segments.some((s) => s.kind !== 'clean'));
  out.push(`| test | runs | verdicts | evidence (window) | flake rate | flip rate | quarantine | segments (runs with an unexpected result) |`, '|---|---:|---|---:|---:|---:|---|---|');
  for (const t of shown) {
    const v = Object.entries(t.verdicts).map(([k, n]) => `${k.toLowerCase()} ${n}`).join(', ');
    const q = t.quarantineLog.map((x) => `#${x.since}${x.released !== undefined ? `–#${x.released}` : '–'}`).join(' ') || '-';
    const seg = t.segments.map((s) => `#${s.fromSeq}–#${s.toSeq} ${s.kind} ${s.unexpected}/${s.runs}`).join('; ');
    out.push(`| ${t.testId} | ${t.runs} | ${v} | ${t.evidence} (${t.windowEvidence}) | ${t.flakeRate.toFixed(2)} | ${t.flipRate.toFixed(2)} | ${q}${t.quarantined ? ' (in)' : ''} | ${seg} |`);
  }
  const cps = shown.flatMap((t) => t.changepoints.map((c) => ({ t, c })));
  if (cps.length) {
    out.push('', 'changepoints:');
    for (const { t, c } of cps) out.push(`  ${t.testId}: at #${c.seq} (${c.invocation}) ${c.before.toFixed(2)} -> ${c.after.toFixed(2)}, found at #${c.foundSeq}${c.sourcesChanged ? ', the sources changed there' : ''}`);
  }
  const bs = shown.flatMap((t) => t.breaks.map((b) => ({ t, b })));
  if (bs.length) {
    out.push('', 'breaks the watch caught (quarantined, failed anyway):');
    for (const { t, b } of bs) out.push(`  ${t.testId}: #${b.seq} (${b.invocation}) ${b.note}`);
  }
  if (cs.length) {
    out.push('', 'failure clusters:');
    for (const c of cs.slice(0, 10)) out.push(`  ${c.failures}x ${c.pattern} (${c.tests.length} tests)`);
  }
  return out.join('\n');
}

export interface WatchPolicy {
  /**
   * a quarantined test's failures are a break when the flake would fail that many attempts in a row
   * with less than this probability; with correction 'bonferroni', the chance that a run fails by
   * a false alarm of any of its quarantined tests: each gets alpha / m, m the quarantined tests
   */
  alpha: number;
  /**
   * 'bonferroni': alpha for the run, split over the quarantined tests (the family); 'none': alpha for
   * each test; over all runs, a slot of the watches' stream each: 'spend' (alpha for any false alarm
   * ever), 'lond' (alpha for the share of false alarms among the alarms)
   */
  correction: Correction;
  /** attempts of a watched test in one run (the suite's retries count in) */
  maxAttempts: number;
  /** spend and lond: spread alpha over each period of this many runs, not over all the watches to come (see the top of this file) */
  period?: number;
  /** spend and lond: spread alpha over each period of this much time, by the run's time (instead of period) */
  span?: TimeSpan;
  /** with a period: the share of its alpha there at its start (the rest accrues by run, or by time) */
  upfront?: number;
  /** z of the one-sided upper bound on the test's failure rate per attempt */
  z: number;
  /** its failure rate is taken from its last this many verdicts on code it passed on (the flake as it is now, not as it was on older code) */
  window: number;
}

export type Correction = 'none' | 'bonferroni' | 'spend' | 'lond';
export const CORRECTIONS: Correction[] = ['none', 'bonferroni', 'spend', 'lond'];
/** whether the correction is over all runs (a stream of watches) */
export const online = (c: Correction) => c === 'spend' || c === 'lond';

export const DEFAULT_WATCH: WatchPolicy = { alpha: 0.01, correction: 'lond', maxAttempts: 10, z: 1.645, window: 30 };

/** the alpha each test is held to: the run's, split over the family of m quarantined tests (Bonferroni), or its own */
export const alphaOf = (policy: WatchPolicy, m: number) => (policy.correction === 'bonferroni' ? policy.alpha / Math.max(1, m) : policy.alpha);

/**
 * Slot t's share of the stream's alpha (t from 1): Javanmard and Montanari's sequence (2018, eq. 31,
 * as in onlineFDR), C log(max(t, 2)) / (t e^sqrt(log t)), C so that it sums to 1. It falls slowly:
 * 5.5% for the first watch, 0.4% for the 10th, 0.04% for the 100th; 31% of it is spent by the
 * 1000th, the rest kept for later.
 */
export const gammaAt = (t: number) => (0.0790819667 * Math.log(Math.max(t, 2))) / (t * Math.exp(Math.sqrt(Math.log(t))));

/** the level of the watch in slot t, D alarms raised before it opened (LOND), for an online correction */
export const watchAlpha = (policy: WatchPolicy, t: number, alarms: number) => levelOf(policy, gammaAt(t), alarms);

/** with a period: the share of its alpha accrued when this share of it has gone by (its runs, or its time) */
export const accruedOf = (policy: WatchPolicy, elapsed: number) => {
  const up = policy.upfront ?? 0.1;
  return Math.min(1, up + (1 - up) * Math.max(0, elapsed));
};

/** with a period of runs: the share of its alpha accrued by its run-th run (from 1) */
export const accruedAt = (policy: WatchPolicy, run: number) => accruedOf(policy, run / policy.period!);

/** whether the policy spreads alpha over periods (of runs, or of time) */
export const periodic = (policy: WatchPolicy) => !!(policy.period || policy.span);

/**
 * An operating period of time: ms long, or months calendar months (UTC), counted from origin (ms;
 * default 0, 1970-01-01: 3 months are the calendar quarters, 12 the years). Months count from the
 * first of the origin's month.
 */
export interface TimeSpan {
  ms?: number;
  months?: number;
  origin?: number;
}

const monthStart = (m: number) => Date.UTC(Math.floor(m / 12), ((m % 12) + 12) % 12, 1);
const monthOf = (t: number) => {
  const d = new Date(t);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};
/** the start of the index-th period of time (ms) */
export const periodStart = (span: TimeSpan, index: number) =>
  span.months ? monthStart(monthOf(span.origin ?? 0) + index * span.months) : (span.origin ?? 0) + index * span.ms!;

/** the period of time a run at this time (ms) is in: its index from the origin's, its start and end (ms) */
export function periodAt(span: TimeSpan, at: number): { index: number; start: number; end: number } {
  if (!(span.months ? span.months >= 1 : (span.ms ?? 0) > 0)) throw new Error('a period of time needs ms or months');
  const index = span.months ? Math.floor((monthOf(at) - monthOf(span.origin ?? 0)) / span.months) : Math.floor((at - (span.origin ?? 0)) / span.ms!);
  return { index, start: periodStart(span, index), end: periodStart(span, index + 1) };
}

/** a period's name in notes: its number (of runs), or the day it starts (of time; its minute, if not a day's start) */
export const periodName = (policy: WatchPolicy, index: number) => {
  if (!policy.span) return `period ${index + 1}`;
  const iso = new Date(periodStart(policy.span, index)).toISOString();
  return `the period from ${iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : `${iso.slice(0, 16)}Z`}`;
};

/** the level of a watch that took this share of the stream's alpha (gamma_t, or a period's), D alarms before it (LOND) */
export const levelOf = (policy: WatchPolicy, share: number, alarms: number) => policy.alpha * share * (policy.correction === 'lond' ? alarms + 1 : 1);

/** the watches' stream over all runs, as the results database has it when a run starts */
export interface WatchStream {
  /** the last slot taken (0: none yet) */
  last: number;
  /** LOND's discoveries, D: the breaks the stream has alarmed on (by test, variant and sources digest), or with count 'watches' its alarms */
  alarms: number;
  /** the breaks counted in alarms (absent: alarms counts alarms, and each test alarmed in this run adds one) */
  units?: Set<string>;
  /** undecided watches on code their test has not passed on, by test, variant and sources digest: they go on in the next run on that code */
  open: Map<string, { slot: number; alpha: number; skip: number; alarms?: number; share?: number; period?: number | null }>;
  /** watches that raised an alarm on code their test has not passed on, the same way: their slots. A failure on that code fails the run at once (a known break: no new watch, no new slot) */
  alarmed?: Map<string, number>;
  /** a shard of a run (index from 1, of count): the shards take every count-th slot, from the same stream (and 1 / count of what a period has left) */
  shard?: { index: number; count: number };
  /**
   * with a period: the one this run is in (from 0; of time, from the origin's), the run in it (from 1,
   * of runs) or the share of it gone by at the run's time (of time: elapsed, and its start and end in
   * ms), the shares its watches took in earlier runs, and its alarms (breaks, as alarms is)
   */
  period?: { index: number; run?: number; elapsed?: number; start?: number; end?: number; spent: number; alarms: number; units?: Set<string> };
  /** the lane of runs that may run at once (index from 1, of count): its slots are index mod count, its part of a period 1 / count; last is the lane's */
  lane?: { index: number; count: number };
}

/** a watch this run opened or went on with */
export interface RunWatch {
  testId: string;
  variantHash: string;
  sources: string | null;
  /** 'code': on code the test has not passed on (it goes on in the next run on that code); 'reason': on code it has, with a new reason */
  kind: 'code' | 'reason';
  slot: number;
  alpha: number;
  /** its share of the stream's alpha: gamma_t, or of its period's */
  share: number;
  /** the period it opened in (null: no period) */
  period: number | null;
  /** D: the breaks alarmed before it opened (in its period, with one) */
  alarms: number;
  /** the failed attempts on its code up to the one that opened it, which its p does not count */
  skip: number;
  /** opened in an earlier run */
  carried: boolean;
  /** its lane (of lanes) */
  lane: number;
  lanes: number;
}

/** the n-th slot after last (n from 1) of lane i of L: the slots t > last with t = i mod L */
export const laneSlot = (last: number, n: number, i = 1, L = 1) => last + ((((i - last - 1) % L) + L) % L) + 1 + (n - 1) * L;

/** a CI run as its environment names it: its number in the sequence of runs, a job of it (not a shard), a rerun's attempt */
export interface CiRun {
  run: number;
  /** the variable the number came from */
  from: string;
  /** a job of the run that runs at once with its others (index from 1, of total) */
  job?: { index: number; total: number };
  /** a rerun (attempt from 1): it keeps the run's number and lane, though it runs later */
  attempt?: number;
}

/** the run numbers CI services set, in this order (PROCTOR_RUN_NUMBER: one sequence over workflows that share a database) */
export const RUN_NUMBERS = ['PROCTOR_RUN_NUMBER', 'GITHUB_RUN_NUMBER', 'CI_PIPELINE_IID', 'BUILDKITE_BUILD_NUMBER', 'CIRCLE_BUILD_NUM', 'BUILD_NUMBER'];
/** a run's parallel jobs: index, total, and what the index counts from (PROCTOR_JOB_INDEX from 0, as GitHub's strategy.job-index) */
const JOBS: [string, string, number][] = [
  ['PROCTOR_JOB_INDEX', 'PROCTOR_JOB_TOTAL', 0],
  ['CI_NODE_INDEX', 'CI_NODE_TOTAL', 1],
  ['CIRCLE_NODE_INDEX', 'CIRCLE_NODE_TOTAL', 0],
  ['BUILDKITE_PARALLEL_JOB', 'BUILDKITE_PARALLEL_JOB_COUNT', 0],
];

/** the CI run this process is part of, from its environment (undefined: none, a local run) */
export function ciRunOf(env: Record<string, string | undefined>): CiRun | undefined {
  const whole = (x: string | undefined) => (x !== undefined && /^\d+$/.test(x.trim()) ? Number(x) : undefined);
  const from = RUN_NUMBERS.find((k) => (whole(env[k]) ?? 0) >= 1);
  if (!from) return undefined;
  const ci: CiRun = { run: whole(env[from])!, from };
  for (const [i, t, base] of JOBS) {
    const index = whole(env[i]);
    const total = whole(env[t]);
    if (index === undefined || total === undefined) continue;
    if (total > 1 && index - base + 1 >= 1 && index - base + 1 <= total) ci.job = { index: index - base + 1, total };
    break;
  }
  const attempt = whole(env.PROCTOR_RUN_ATTEMPT ?? env.GITHUB_RUN_ATTEMPT);
  if (attempt !== undefined && attempt > 1) ci.attempt = attempt;
  return ci;
}

/** a run of the database's, as lanes see it: its number, and the runs before it its copy did not have (null: not known, an empty copy) */
export interface CiRunRecord {
  run: number;
  unseen: number[] | null;
}

/** the runs before run (up to window of them) its copy does not have */
export const unseenOf = (run: number, has: { has(n: number): boolean }, window = 64) => {
  const out: number[] = [];
  for (let n = Math.max(1, run - window); n < run; n++) if (!has.has(n)) out.push(n);
  return out;
};

/** the run pairs (later, earlier) that ran at once: the earlier was not in the later's copy, and is in the database now */
export const ranAtOnce = (history: CiRunRecord[], present: { has(n: number): boolean }) =>
  history.flatMap((h) => (h.unseen ?? []).filter((n) => n < h.run && present.has(n)).map((n): [number, number] => [h.run, n]));

/**
 * The fewest lanes W for runs by their number ((n - 1) mod W): the smallest W under which at most
 * tolerance of the recent runs (the last `recent` the history has) would have shared a lane with a
 * run at once with them. 1 (no lanes) with no such runs.
 */
export function laneCountOf(history: CiRunRecord[], present: { has(n: number): boolean }, opts: { recent?: number; tolerance?: number; max?: number } = {}) {
  const recent = opts.recent ?? 50;
  const runs = [...new Set(history.map((h) => h.run))].sort((x, y) => y - x).slice(0, recent);
  const keep = new Set(runs);
  const pairs = ranAtOnce(
    history.filter((h) => keep.has(h.run)),
    present,
  );
  const allowed = Math.floor((opts.tolerance ?? 0.05) * runs.length);
  const max = opts.max ?? 65;
  for (let w = 1; w <= max; w++) {
    const shared = new Set(pairs.filter(([m, n]) => (m - n) % w === 0).map(([m]) => m));
    if (shared.size <= allowed) return { count: w, runs: runs.length, pairs, shared: shared.size };
  }
  return { count: max, runs: runs.length, pairs, shared: NaN };
}

/** the lane of a CI run: what it does not have, the lanes and its lane, and the runs of its lane it does not have (they may run at once with it) */
export interface CiLane {
  ci: CiRun;
  /** the runs before it its copy does not have (null: an empty copy) */
  unseen: number[] | null;
  /** the lanes over the run numbers (W), and whether given or learned from how many runs */
  count: number;
  learned?: { runs: number; atOnce: number; shared: number };
  /** its lane (undefined: one lane, none) */
  lane?: { index: number; count: number };
  /** runs of its lane it does not have, past the database's first CI run, nearest first */
  mates: number[];
}

/**
 * A CI run's lane (src/cli.ts, --watch-lane auto): from its number, of W lanes (count, or learned
 * from the history: laneCountOf), times its jobs when it has some (not shards: they split a lane's
 * slots). The history and has are the database's as the run starts.
 */
export function ciLaneOf(ci: CiRun, history: CiRunRecord[], has: { has(n: number): boolean }, opts: { count?: number; window?: number; recent?: number; tolerance?: number; empty?: boolean } = {}): CiLane {
  const unseen = opts.empty ? null : unseenOf(ci.run, has, opts.window);
  const learned = opts.count === undefined ? laneCountOf(history, has, opts) : undefined;
  const W = opts.count ?? learned!.count;
  const J = ci.job?.total ?? 1;
  const index = ((ci.run - 1) % W) * J + (ci.job?.index ?? 1);
  const first = history.reduce((m, h) => Math.min(m, h.run), Infinity);
  return {
    ci,
    unseen,
    count: W,
    ...(learned ? { learned: { runs: learned.runs, atOnce: new Set(learned.pairs.map(([m]) => m)).size, shared: learned.shared } } : {}),
    ...(W * J > 1 ? { lane: { index, count: W * J } } : {}),
    // past the database's first CI run: the runs before it were not recorded, not at once
    mates: (unseen ?? []).filter((n) => (ci.run - n) % W === 0 && n > first).reverse(),
  };
}

/** a watch as the results database keeps it (debt: slots that pay back what runs at once spent twice) */
export interface WatchRecord {
  slot: number;
  testId: string;
  variantHash: string;
  sources: string | null;
  kind: string;
  alpha: number;
  alarms: number;
  skip: number;
  outcome: string;
  share: number | null;
  period: number | null;
  lane: number | null;
  lanes: number | null;
  openedInvocation: string;
  lastInvocation: string;
  movedFrom: number | null;
}

const ownLane = (r: WatchRecord, i: number, L: number) => (r.lanes ?? 1) === L && (r.lane ?? 1) === i;
const otherLane = (r: WatchRecord, i: number, L: number) => (r.lanes ?? 1) === L && (r.lane ?? 1) !== i;
/** the last slot a lane's next watch must come after: the lane's own and those of no lane of its kind (older ones, other lane counts) */
const lastOf = (rows: Iterable<WatchRecord>, i: number, L: number) => {
  let last = 0;
  for (const r of rows) if (!otherLane(r, i, L)) last = Math.max(last, r.slot);
  return last;
};

/**
 * The watches' stream for the next run, from the results database's watches and runs (a run in n
 * shards once): the lane's last slot, D (all lanes': the breaks alarmed on, by test, variant and
 * sources; count 'watches': the alarm rows), the lane's undecided watches on code their test has not
 * passed on, the alarms on such code (all lanes'), and with a period the one the run is in (by its
 * place among the runs, or with a span by its time), the run in it or the share of it gone by, what
 * the lane spent of it (its own shares, 1 / L of those of no lane of its kind, and what it overspent
 * before) and its D.
 */
export function streamOf(
  rows: WatchRecord[],
  opts: {
    runs: number;
    period?: number;
    /** a period of time instead of runs, and the run's time (ms; default now) */
    span?: TimeSpan;
    at?: number;
    lane?: { index: number; count: number };
    shard?: { index: number; count: number };
    count?: 'breaks' | 'watches';
  },
): WatchStream {
  const i = opts.lane?.index ?? 1;
  const L = opts.lane?.count ?? 1;
  const key = (r: WatchRecord) => `${r.testId}\u0000${r.variantHash}\u0000${r.sources}`;
  const watch = rows.filter((r) => r.kind !== 'debt');
  // D: the breaks alarmed on (a test on its code: the lanes' alarms on it are one), or the alarms
  const byBreaks = (opts.count ?? 'breaks') === 'breaks';
  const dOf = (alarms: WatchRecord[]) => {
    const units = new Set(alarms.map(key));
    return byBreaks ? { alarms: units.size, units } : { alarms: alarms.length };
  };
  const alarmRows = watch.filter((r) => r.outcome === 'alarm');
  const stream: WatchStream = {
    last: lastOf(rows, i, L),
    ...dOf(alarmRows),
    open: new Map(
      watch
        .filter((r) => ownLane(r, i, L) && r.outcome === 'undecided' && r.kind === 'code' && r.sources !== null)
        .map((r) => [key(r), { slot: r.slot, alpha: r.alpha, skip: r.skip, alarms: r.alarms, share: r.share ?? NaN, period: r.period }]),
    ),
    alarmed: new Map(watch.filter((r) => r.outcome === 'alarm' && r.kind === 'code' && r.sources !== null).map((r) => [key(r), r.slot])),
    ...(opts.shard ? { shard: opts.shard } : {}),
    ...(L > 1 ? { lane: { index: i, count: L } } : {}),
  };
  if (opts.period || opts.span) {
    // the period the run is in: by its place among the runs, or by its time
    let index: number;
    let where: { run: number } | { elapsed: number; start: number; end: number };
    if (opts.span) {
      const at = opts.at ?? Date.now();
      const { index: x, start, end } = periodAt(opts.span, at);
      index = x;
      where = { elapsed: Math.min(1, Math.max(0, (at - start) / (end - start))), start, end };
    } else {
      const N = opts.period!;
      const run = Math.floor(opts.runs + 1e-6) + 1;
      index = Math.floor((run - 1) / N);
      where = { run: run - index * N };
    }
    // what the lane spent of each period: its own, its part of those of no lane of its kind
    const spent = new Map<number, number>();
    for (const r of rows) {
      if (r.period === null || r.share === null) continue;
      const x = ownLane(r, i, L) ? r.share : (r.lanes ?? 1) !== L ? r.share / L : 0;
      spent.set(r.period, (spent.get(r.period) ?? 0) + x);
    }
    // over 1 / L, it is spent out of the next (a period with none spent pays back 1 / L)
    let over = 0;
    let prev: number | undefined;
    for (const p of [...spent.keys()].filter((p) => p < index).sort((x, y) => x - y)) {
      if (prev !== undefined) over = Math.max(0, over - (p - prev - 1) / L);
      over = Math.max(0, over + spent.get(p)! - 1 / L);
      prev = p;
    }
    if (prev !== undefined) over = Math.max(0, over - (index - prev - 1) / L);
    stream.period = { index, ...where, spent: (spent.get(index) ?? 0) + over, ...dOf(alarmRows.filter((r) => r.period === index)) };
  }
  return stream;
}

const OUTCOME_RANK: Record<string, number> = { undecided: 0, passed: 1, alarm: 2 };

/** what runs at once spent twice, as a merge found it */
export interface Twice {
  slot: number;
  testId: string;
  /** slot: another watch on its slot, it moved; went on: two runs went on with it at once */
  how: 'slot' | 'went on';
  movedTo?: number;
}

/**
 * Another database's watches into this one's (src/resultdb.ts, merge): the rows to write, and what
 * runs at once spent twice. A watch is its first invocation and first slot. One on a slot this one
 * has another watch on moves to a free slot of its lane. One that both went on with, neither knowing
 * the other's last invocation (known: the invocations each had, besides those its watches name), had
 * one more chance to cross its level: it keeps the stronger outcome and goes on. Either way what was
 * spent twice is paid back: with a period, a debt of that share in its period; without, debts on the
 * lane's next slots till their gamma (with a moved watch's new slot's) covers it. A watch the other
 * went on with after this one's last invocation replaces it.
 *
 * Why one share for each run at once that went on with a watch is enough: the database keeps the
 * attempts in order, a merge adds the other's after its own, and a run sees what its copy had and its
 * own attempts. The level is crossed by the first attempts after its skip; once the database has
 * enough of them, every later run sees the same first ones (one chance, as in one run after
 * another). Runs that cross it with attempts of their own each had a copy without enough, so none saw
 * the others' attempts: they ran at once, and each but the first is found at its merge.
 */
export function mergeWatches(
  existing: WatchRecord[],
  incoming: WatchRecord[],
  known: { existing?: { has(id: string): boolean }; incoming?: { has(id: string): boolean } } = {},
): { rows: WatchRecord[]; twice: Twice[] } {
  const seen = (rows: WatchRecord[], ids?: { has(id: string): boolean }) => {
    const named = new Set(rows.flatMap((r) => [r.openedInvocation, r.lastInvocation]));
    return { has: (id: string) => named.has(id) || !!ids?.has(id) };
  };
  const knows = { existing: seen(existing, known.existing), incoming: seen(incoming, known.incoming) };
  const all = new Map(existing.map((r) => [r.slot, r]));
  const id = (r: WatchRecord) => `${r.kind === 'debt' ? `debt\u0000${r.slot}` : r.movedFrom ?? r.slot}\u0000${r.openedInvocation}`;
  const byId = new Map(existing.map((r) => [id(r), r]));
  const out = new Map<number, WatchRecord>();
  const twice: Twice[] = [];
  const put = (r: WatchRecord) => {
    all.set(r.slot, r);
    byId.set(id(r), r);
    out.set(r.slot, r);
  };
  // a free slot of r's lane: past this one's and the other's, so no watch of the other lands on it later
  const free = (r: WatchRecord) => {
    const i = r.lane ?? 1;
    const L = r.lanes ?? 1;
    return laneSlot(Math.max(lastOf(all.values(), i, L), lastOf(incoming, i, L)), 1, i, L);
  };
  const repay = (r: WatchRecord, owed: number) => {
    const debt = (slot: number, share: number, period: number | null) => put({ ...r, slot, kind: 'debt', outcome: 'debt', share, period, alpha: 0, movedFrom: r.movedFrom ?? r.slot });
    if (r.period !== null) return owed > 0 ? debt(free(r), owed, r.period) : undefined;
    while (owed > 1e-15) {
      const t = free(r);
      debt(t, gammaAt(t), null);
      owed -= gammaAt(t);
    }
  };
  for (const inc of [...incoming].sort((a, b) => a.slot - b.slot)) {
    const ex = byId.get(id(inc));
    if (inc.kind === 'debt') {
      // a debt the other paid at a merge of its own: here too, on its slot if free
      if (ex) continue;
      if (!all.has(inc.slot)) put(inc);
      else repay({ ...inc, slot: inc.movedFrom ?? inc.slot }, inc.share ?? 0);
      continue;
    }
    if (!ex) {
      if (!all.has(inc.slot)) {
        put(inc);
        continue;
      }
      // another watch on this slot, from a run at once: a slot of its own, and what it spent twice paid back
      const moved = { ...inc, slot: free(inc), movedFrom: inc.movedFrom ?? inc.slot };
      put(moved);
      twice.push({ slot: inc.slot, testId: inc.testId, how: 'slot', movedTo: moved.slot });
      if (inc.period === null) repay(moved, (inc.share ?? gammaAt(inc.slot)) - gammaAt(moved.slot));
      continue;
    }
    if (inc.lastInvocation === ex.lastInvocation || knows.existing.has(inc.lastInvocation)) continue;
    if (knows.incoming.has(ex.lastInvocation)) {
      put({ ...inc, slot: ex.slot, movedFrom: ex.movedFrom });
      continue;
    }
    // two runs went on with it at once: one more chance to cross its level; it goes on unless one ended it
    put({ ...ex, outcome: (OUTCOME_RANK[inc.outcome] ?? 0) > (OUTCOME_RANK[ex.outcome] ?? 0) ? inc.outcome : ex.outcome });
    twice.push({ slot: ex.slot, testId: ex.testId, how: 'went on' });
    repay(ex, ex.share ?? gammaAt(ex.slot));
  }
  return { rows: [...out.values()].sort((a, b) => a.slot - b.slot), twice };
}

/** what the watch knows of a quarantined test, from its history */
export interface WatchProfile {
  testId: string;
  variantHash: string;
  /** quarantined since this verdict */
  since: number;
  /** its attempts in its last policy.window verdicts on code it passed on, and of those the failed ones */
  attempts: number;
  failed: number;
  /** an upper bound on its failure rate per attempt (the flake's), from those */
  pFlake: number;
  /** failure clusters it has failed with, on code it passed on (all of its history) */
  clusters: Set<string>;
  /** an upper bound on the chance per attempt that it fails with a reason it had not failed with (each of clusters was new once), over all its attempts on code it passed on */
  pNovel: number;
  /** sources digests it has passed on */
  passedOn: Set<string>;
  /** the failure clusters of its failed attempts on code it has not passed on, per sources digest */
  failedOn: Map<string, string[]>;
}

/** Wilson's score interval, its upper end: the failure rate the flake has at most (z = 1.645: 95%) */
export function wilsonUpper(x: number, n: number, z: number): number {
  if (n === 0) return 1;
  const p = x / n;
  const z2 = z * z;
  return Math.min(1, (p + z2 / (2 * n) + z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n));
}

/** the cluster of a failure without a message (the database has none for it) */
const NO_REASON = failureCluster('failed').id;
const clusterOf = (c: TestCase) => failureCluster((c.message ?? 'failed').slice(0, 1024));

/** What the watch knows of a test from its history in the database (since: the verdict it was quarantined at). */
export function profileOf(db: ResultDb, testId: string, variantHash: string, since: number, policy: WatchPolicy = DEFAULT_WATCH): WatchProfile {
  const rows = db.attemptsOf(testId, variantHash).filter((r) => r.status !== 'SKIPPED');
  const passedOn = new Set(rows.filter((r) => r.status === 'PASSED' && r.sources).map((r) => r.sources!));
  const known = rows.filter((r) => r.sources && passedOn.has(r.sources));
  // the rate from recent verdicts: a flake a change brought in is not diluted by the code before it
  const seqs = [...new Set(known.map((r) => r.seq))];
  const recent = seqs.length > policy.window ? known.filter((r) => r.seq >= seqs[seqs.length - policy.window]) : known;
  const failed = recent.filter((r) => r.status === 'FAILED');
  const failedOn = new Map<string, string[]>();
  for (const r of rows) if (r.status === 'FAILED' && r.sources && !passedOn.has(r.sources)) failedOn.set(r.sources, [...(failedOn.get(r.sources) ?? []), r.failure_cluster ?? NO_REASON]);
  const clusters = new Set(known.filter((r) => r.status === 'FAILED').map((r) => r.failure_cluster ?? NO_REASON));
  return {
    testId,
    variantHash,
    since,
    attempts: recent.length,
    failed: failed.length,
    pFlake: wilsonUpper(failed.length, recent.length, policy.z),
    clusters,
    pNovel: wilsonUpper(clusters.size, known.length, policy.z),
    passedOn,
    failedOn,
  };
}

/** The watch's profile of every quarantined test, from the database. */
export function watchProfiles(db: ResultDb, policy: WatchPolicy = DEFAULT_WATCH): Map<string, WatchProfile> {
  return new Map(db.quarantined().map((q) => [`${q.test_id}\u0000${q.variant_hash}`, profileOf(db, q.test_id, q.variant_hash, q.since_seq, policy)]));
}

/**
 * The triage of a run's failures (src/verdict.ts) from the quarantine: a test not quarantined is
 * ordinary; a quarantined one is excused, or, with watch, watched (see the top of this file).
 * key: a case's test and variant, as the profiles are keyed; sources: the digest of the code the case runs on now (src/sources.ts);
 * family: the quarantined tests the run's alpha is split over (default: all of profiles).
 */
export function triageOf(
  profiles: Map<string, WatchProfile>,
  opts: { key: (c: TestCase) => string; sources: (c: TestCase) => string | undefined; watch?: boolean; policy?: WatchPolicy; family?: number; stream?: WatchStream },
): Triage & { watches: () => RunWatch[] } {
  const policy = opts.policy ?? DEFAULT_WATCH;
  const m = opts.family ?? profiles.size;
  const alpha = alphaOf(policy, m);
  const under = policy.correction === 'bonferroni' && m > 1 ? `under ${alpha.toExponential(1)} (${policy.alpha} over ${m} quarantined tests)` : `under ${alpha}`;
  // over all runs: each watch's slot and level, the same for every call on its test in this run
  const stream: WatchStream = opts.stream ?? { last: 0, alarms: 0, open: new Map() };
  const watches = new Map<string, RunWatch>();
  // the breaks this run alarmed on: test, variant and sources, as the stream's units
  const alarmed = new Set<string>();
  let taken = 0;
  // with a period: what of it is there for this run's watches (a shard: its part), and what they took
  const pd = periodic(policy) && stream.period ? stream.period : undefined;
  const lane = stream.lane ?? { index: 1, count: 1 };
  const accrued = pd ? (pd.elapsed !== undefined ? accruedOf(policy, pd.elapsed) : accruedAt(policy, pd.run ?? 1)) : 0;
  let bank = pd ? Math.max(0, accrued / lane.count - pd.spent) / (stream.shard?.count ?? 1) : 0;
  const watchOf = (k: string, p: WatchProfile, src: string | undefined, newCode: boolean, before: number, now: { id: string }[]): RunWatch => {
    const had = watches.get(k);
    if (had) return had;
    let w: RunWatch;
    const carried = newCode ? stream.open.get(`${k}\u0000${src}`) : undefined;
    const base = { testId: p.testId, variantHash: p.variantHash, sources: src ?? null, kind: newCode ? ('code' as const) : ('reason' as const), lane: lane.index, lanes: lane.count };
    // D: the stream's (or period's), and the breaks this run alarmed on that it has not counted
    const counted = pd ? pd.units : stream.units;
    const alarms = (pd ? pd.alarms : stream.alarms) + (counted ? [...alarmed].filter((u) => !counted.has(u)).length : alarmed.size);
    // one that goes on keeps what it opened with
    if (carried) w = { ...base, slot: carried.slot, alpha: carried.alpha, skip: carried.skip, share: carried.share ?? NaN, period: carried.period ?? null, alarms: carried.alarms ?? alarms, carried: true };
    else {
      taken++;
      // the lane's slots after the last; a shard's: every n-th of them
      const slot = laneSlot(stream.last, stream.shard ? (taken - 1) * stream.shard.count + stream.shard.index : taken, lane.index, lane.count);
      // the attempt that opens it: the first failure on this code, else the first with a new reason
      const at = before + (newCode ? 0 : now.findIndex((x) => !p.clusters.has(x.id)));
      // its share: half of what the period has left, or gamma_t
      const share = pd ? bank / 2 : gammaAt(slot);
      bank -= pd ? share : 0;
      w = { ...base, slot, alpha: levelOf(policy, share, alarms), share, period: pd ? pd.index : null, alarms, skip: at + 1, carried: false };
    }
    watches.set(k, w);
    return w;
  };
  const triage: Triage = (c, attempts) => {
    const p = profiles.get(opts.key(c));
    if (!p) return undefined;
    const since = `quarantined since #${p.since}`;
    if (opts.watch === false) return { exonerate: since };
    const src = opts.sources(c);
    const newCode = src !== undefined && !p.passedOn.has(src);
    const now = attempts.filter((a) => a.status === 'failed').map(clusterOf);
    const novelNow = now.filter((x) => !p.clusters.has(x.id));
    if (!newCode && !novelNow.length) return { exonerate: since };
    // the failed attempts on this code, earlier runs' first, and the chance the flake fails each way
    const before = src !== undefined ? (p.failedOn.get(src) ?? []) : [];
    const ids = [...before, ...now.map((x) => x.id)];
    const n = ids.length;
    const novel = ids.filter((id) => !p.clusters.has(id)).length;
    const pn = Math.min(p.pNovel, p.pFlake);
    const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
    const why = `${newCode ? ' on code it has not passed on' : ''}${novel ? `, ${novel} with a reason it has not failed with${novelNow.length ? ` (${novelNow[novelNow.length - 1].pattern.slice(0, 60)})` : ''}` : ''}`;
    const rate = `at most ${pct(p.pFlake)} per attempt, from ${p.failed}/${p.attempts}${novel ? `; with a new reason at most ${pct(pn)}, from ${p.clusters.size} reason${p.clusters.size === 1 ? '' : 's'}` : ''}`;
    let pf: number;
    let level: number;
    let lvl: string;
    let counted = '';
    if (online(policy.correction)) {
      // over all runs: the attempts after the one that opened the watch, against its slot's level
      const k = opts.key(c);
      const known = newCode ? stream.alarmed?.get(`${k}\u0000${src}`) : undefined;
      if (known !== undefined) return { fail: `${since}, but ${n} attempts failed in a row${why}, and watch #${known} raised an alarm on this code: a known break, not watched again` };
      const w = watchOf(k, p, src, newCode, before.length, now);
      const rest = ids.slice(w.skip);
      const nov = rest.filter((id) => !p.clusters.has(id)).length;
      pf = p.pFlake ** (rest.length - nov) * pn ** nov;
      level = w.alpha;
      const of = w.period !== null && Number.isFinite(w.share) ? `${w.share.toExponential(1)} of ${periodName(policy, w.period)}` : w.period === null ? `γ(${w.slot})` : `its share of ${periodName(policy, w.period)}`;
      const inPeriod = w.period !== null ? ' in its period' : '';
      lvl = `under ${level.toExponential(1)} (watch #${w.slot}, ${policy.correction === 'lond' ? `LOND: ${policy.alpha} × ${of} × ${w.alarms + 1}, ${w.alarms} break${w.alarms === 1 ? '' : 's'} alarmed before it${inPeriod}` : `α-spending: ${policy.alpha} × ${of}`})`;
      counted = ` the ${rest.length} after the one that opened the watch`;
      if (pf < level) alarmed.add(`${k}\u0000${src ?? null}`);
    } else {
      pf = p.pFlake ** (n - novel) * pn ** novel;
      level = alpha;
      lvl = under;
    }
    if (pf < level) return { fail: `${since}, but ${n} attempts failed in a row${why}: the flake (${rate}) would fail${counted || ' them'} with p = ${pf.toExponential(1)}, ${lvl}` };
    if (attempts.length < policy.maxAttempts) return 'retry';
    return { exonerate: `${since}; watched: ${n} attempts failed${why}, p = ${pf.toExponential(1)} for the flake (${rate}) to fail${counted || ' them'}, not ${lvl}: not enough to tell` };
  };
  return Object.assign(triage, { watches: () => [...watches.values()] });
}
