// When a failed test is worth another attempt (src/executor.ts runs the retries, src/verdict.ts's
// Triage decides each one).
//
// A retry is for a flake: it turns a red run green when the failure was the test's, not the code's.
// A failure the change explains fails again, and its retries only add to the run: an end-to-end
// test that waits out a 30s timeout waits it out on every attempt. After k failed attempts in a row:
//
//   P(flake | k) = (1 - b) q^k / ((1 - b) q^k + b)
//
// where b is the chance that the code is broken for the test: its risk (src/risk.ts), what it ran
// that the change touched, else its own rate. q is the chance that one attempt fails on code the test
// passes on: its failed attempts in the runs where its verdict was passed or flaky (the results
// database), smoothed toward its suite's rate, and that toward Q0. Another attempt runs while
//
//   P(flake | k) × redCost ≥ its time
//
// the expected cost of the red run that a retry would turn green, against what the retry costs for
// sure. Its time is that of the last failed attempt: a test that timed out times out again. Cheap
// tests keep their retries. A slow one the change touches stops after its first failure, with a
// note. Without a risk (no map, an order other than fail-first) the suite's retries stand.

import type { ResultDb } from './resultdb.ts';
import type { TestCase } from './results.ts';
import type { Triage } from './verdict.ts';

/** a test's attempts on good code: failed, all */
export interface FlakeCounts {
  x: number;
  n: number;
}

/** prior chance that an attempt fails on good code, and its weight in attempts, for a suite and for a test in it */
export const Q0 = 0.02;
const SUITE_WEIGHT = 20;
const TEST_WEIGHT = 10;
/** default cost of a red run that a retry would have turned green: 10 minutes of someone's time */
export const DEFAULT_RED_COST_MS = 600_000;

/** per test (its id and variant hash) and per suite, failed attempts and attempts in runs where its verdict was passed or flaky */
export function flakeCounts(db: ResultDb): { tests: Map<string, FlakeCounts>; suites: Map<string, FlakeCounts> } {
  const rows = db.db
    .prepare(
      `SELECT r.test_id, r.variant_hash, SUM(CASE WHEN r.status = 'FAILED' THEN 1 ELSE 0 END) AS x, COUNT(*) AS n
       FROM results r JOIN verdicts v ON v.invocation_id = r.invocation_id AND v.test_id = r.test_id AND v.variant_hash = r.variant_hash
       WHERE v.verdict IN ('PASSED', 'FLAKY') AND r.status != 'SKIPPED'
       GROUP BY r.test_id, r.variant_hash`,
    )
    .all() as { test_id: string; variant_hash: string; x: number; n: number }[];
  const tests = new Map<string, FlakeCounts>();
  const suites = new Map<string, FlakeCounts>();
  for (const r of rows) {
    const c = { x: Number(r.x), n: Number(r.n) };
    tests.set(`${r.test_id}\u0000${r.variant_hash}`, c);
    const suite = r.test_id.slice(0, r.test_id.indexOf('://'));
    const s = suites.get(suite) ?? { x: 0, n: 0 };
    suites.set(suite, { x: s.x + c.x, n: s.n + c.n });
  }
  return { tests, suites };
}

/** q: an attempt's chance to fail on good code, the test's counts on its suite's, on Q0 */
export function flakeRate(test: FlakeCounts | undefined, suite: FlakeCounts | undefined): number {
  const qs = ((suite?.x ?? 0) + SUITE_WEIGHT * Q0) / ((suite?.n ?? 0) + SUITE_WEIGHT);
  return ((test?.x ?? 0) + TEST_WEIGHT * qs) / ((test?.n ?? 0) + TEST_WEIGHT);
}

/** P(flake | k failed attempts in a row), b the chance that the code is broken for it, q an attempt's chance to fail on good code */
export function flakeChance(b: number, q: number, k: number): number {
  const flake = (1 - b) * q ** k;
  return flake + b > 0 ? flake / (flake + b) : 1;
}

export interface RetryRule {
  /** the chance that the code is broken for this test; undefined: no risk known (the suite's retries stand) */
  breakChance: (c: TestCase) => number | undefined;
  /** q for this test */
  flakeRate: (c: TestCase) => number;
  /** q for a test of the suite that has no counts of its own (the plan's: src/planner.ts, batchMsWhen) */
  suiteFlakeRate?: (suite: string) => number;
  /** its suite's retries */
  retries: (suite: string) => number;
  redCostMs: number;
}

/**
 * How many retries a test the change broke gets under the rule: it fails on every attempt, each
 * taking ms, and runs again while P(flake | k) × redCost ≥ ms, at most its suite's retries (what
 * retryTriage decides, attempt by attempt; the planner's failing case, src/planner.ts).
 */
export function retriesWhenBroken(b: number, q: number, retries: number, redCostMs: number, ms: number): number {
  let k = 0;
  while (k <= retries && flakeChance(b, q, k + 1) * redCostMs >= ms) k++;
  return k;
}

/**
 * The rule as a triage: a failed test whose next attempt is not worth its time fails now, with a
 * note; undefined otherwise (another attempt while its suite's retries last). After all of its
 * retries it says nothing (an ordinary failure).
 */
export function retryTriage(rule: RetryRule): Triage {
  return (c: TestCase, attempts: TestCase[]) => {
    const k = attempts.filter((a) => a.status === 'failed').length;
    if (k === 0 || k !== attempts.length || k > rule.retries(c.suite)) return undefined;
    const b = rule.breakChance(c);
    if (b === undefined) return undefined;
    const q = rule.flakeRate(c);
    const p = flakeChance(b, q, k);
    const ms = c.ms ?? 0;
    if (p * rule.redCostMs >= ms) return undefined;
    return { fail: `not retried: a flake is ${pct(p)} likely after ${k} failed attempt${k > 1 ? 's' : ''} (an attempt fails on good code ${pct(q)} of the time, the change breaks it ${pct(b)}), not worth another ${(ms / 1000).toFixed(1)}s` };
  };
}

const pct = (p: number) => (p >= 0.1 ? `${Math.round(p * 100)}%` : p >= 0.001 ? `${(p * 100).toFixed(1)}%` : `${(p * 100).toExponential(0)}%`);
