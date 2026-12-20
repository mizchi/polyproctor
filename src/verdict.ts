// Verdicts: what the attempts of one test in one run add up to, after the v2 rules of Chromium's
// ResultDB (resultdb/proto/v1/test_verdict.proto; notes/flaky-tests.md):
//
//   failed    failing results and no passing ones
//   flaky     both: the same code passed and failed (Google's definition of a flaky result)
//   passed    passing results and no failing ones
//   skipped   only skips
//   exonerated failing, but excused: the test is quarantined (src/flaky.ts), so its failure does not
//             fail the run. It still ran, and its results are kept.
//
// A quarantined test is watched (src/flaky.ts, triageOf): a failure on code it has not passed on, or
// with a reason it has not failed with, is retried until it passes (a flake) or its failures are too
// many to be the flake (a break: then it fails the run like any test, with a note that says why).
//
// proctor retries a failed test itself (src/executor.ts), in a new process that runs only the failed
// tests, so one run can hold several attempts of a test; the runner's own retries are off.

import type { BatchRun } from './executor.ts';
import type { Status, TestCase } from './results.ts';

export type Verdict = 'passed' | 'failed' | 'flaky' | 'skipped' | 'exonerated';

export interface TestVerdict {
  suite: string;
  file?: string;
  name: string[];
  verdict: Verdict;
  /** the statuses of its attempts, in order */
  attempts: Status[];
  /** why it was exonerated */
  exonerated?: string;
  /** a quarantined test that failed anyway: why its failures are taken for a break */
  note?: string;
  /** a failed test whose retries stopped short of its suite's: why (src/retry.ts) */
  stopped?: string;
  /** the first failure's message */
  message?: string;
}

/**
 * What becomes of a failed test in a run, given its attempts so far (attempt 0 first; the last one
 * failed): undefined, an ordinary failure (retried while its suite's retries last, then failed);
 * 'retry', run it again even past the suite's retries (a quarantined test that proctor watches); or
 * decided: excused (exonerate) or failed with a note (a quarantined test that broke for real).
 */
export type Triage = (c: TestCase, attempts: TestCase[]) => 'retry' | { exonerate: string } | { fail: string } | undefined;

/** a test's identity inside a run: suite, file, names */
export const caseKey = (c: { suite: string; file?: string; name: string[] }) => `${c.suite}\u0000${c.file ?? ''}\u0000${c.name.join('\u0000')}`;

/** A test's verdict from its attempts' statuses (exoneration aside). */
export function verdictOf(attempts: Status[]): Exclude<Verdict, 'exonerated'> {
  const failed = attempts.includes('failed');
  const passed = attempts.includes('passed');
  if (failed && passed) return 'flaky';
  if (failed) return 'failed';
  if (passed) return 'passed';
  return 'skipped';
}

/**
 * The verdicts of a run's cases, attempts in the order given (attempt 0 first). triage: whether a
 * failing test is excused, or failed with a note (a quarantined one).
 */
export function verdictsOf(cases: (TestCase & { attempt?: number })[], triage?: Triage): TestVerdict[] {
  const by = new Map<string, (TestCase & { attempt?: number })[]>();
  for (const c of cases) {
    const k = caseKey(c);
    by.set(k, [...(by.get(k) ?? []), c]);
  }
  const out: TestVerdict[] = [];
  for (const cs of by.values()) {
    const sorted = [...cs].sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0));
    const attempts = sorted.map((c) => c.status);
    const v = verdictOf(attempts);
    const t = v === 'failed' ? triage?.(sorted.findLast((c) => c.status === 'failed')!, sorted) : undefined;
    const why = t && t !== 'retry' && 'exonerate' in t ? t.exonerate : undefined;
    // 'retry' here: it could not run again (a crash took the batch); a failure, not hidden
    const note = t === 'retry' ? 'quarantined and watched, but its retries did not run to the end' : t && 'fail' in t ? t.fail : undefined;
    const first = sorted.find((c) => c.status === 'failed');
    out.push({
      suite: sorted[0].suite,
      ...(sorted[0].file !== undefined ? { file: sorted[0].file } : {}),
      name: sorted[0].name,
      verdict: why ? 'exonerated' : v,
      attempts,
      ...(why ? { exonerated: why } : {}),
      ...(note ? { note } : {}),
      ...(first?.message ? { message: first.message } : {}),
    });
  }
  return out;
}

/**
 * The tests that failed for good, one per entry: where, which, how many attempts, and the first line
 * of the first failure's message; empty when none did. A run without a reporter ends with it.
 */
export function failedText(vs: TestVerdict[]): string {
  const f = vs.filter((v) => v.verdict === 'failed');
  if (!f.length) return '';
  const one = (v: TestVerdict, i: number) =>
    `  ${i + 1}) ${v.suite}${v.file ? ` ${v.file}` : ''} ${v.name.join(' > ')}${v.attempts.length > 1 ? ` (all ${v.attempts.length} attempts)` : ''}${v.note ? ` (${v.note})` : ''}` +
    `${v.message ? `\n     ${v.message.split('\n')[0]}` : ''}`;
  return `failed (${f.length}):\n${f.map(one).join('\n')}`;
}

export function verdictCounts(vs: TestVerdict[]): Record<Verdict, number> {
  const n: Record<Verdict, number> = { passed: 0, failed: 0, flaky: 0, skipped: 0, exonerated: 0 };
  for (const v of vs) n[v.verdict]++;
  return n;
}

/**
 * The tests a batch was to run by name that gave no result, where the batch ran to its end (no error
 * and not stopped by --bail, nor any of its retries): "UNIT [NAME > ...]". Nothing else says them
 * (§87: a cargo test whose stderr came inside libtest's line was gone from a run's verdicts, and its
 * record said that it failed).
 */
export function lostTests(batches: BatchRun[], cases: TestCase[]): string[] {
  const key = (suite: string, file: string | undefined, name: string[]) => [suite, file ?? '', ...name].join('\u0000');
  const got = new Set(cases.map((c) => key(c.suite, c.file, c.name)));
  return batches
    .filter((b) => [b, ...(b.retries ?? [])].every((a) => !a.error && !a.stopped))
    .flatMap((b) => b.batch.units.flatMap((u) => (u.tests ?? []).filter((n) => !got.has(key(u.suite, u.path, n))).map((n) => `${u.path} [${n.join(' > ')}]`)));
}
