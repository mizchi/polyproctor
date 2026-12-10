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
// pts retries a failed test itself (src/executor.ts), in a new process that runs only the failed
// tests, so one run can hold several attempts of a test; the runner's own retries are off.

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
  /** the first failure's message */
  message?: string;
}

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
 * The verdicts of a run's cases, attempts in the order given (attempt 0 first). exonerate: why a
 * failing test is excused, if it is.
 */
export function verdictsOf(cases: (TestCase & { attempt?: number })[], exonerate?: (c: TestCase) => string | undefined): TestVerdict[] {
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
    const why = v === 'failed' ? exonerate?.(sorted[0]) : undefined;
    const first = sorted.find((c) => c.status === 'failed');
    out.push({
      suite: sorted[0].suite,
      ...(sorted[0].file !== undefined ? { file: sorted[0].file } : {}),
      name: sorted[0].name,
      verdict: why ? 'exonerated' : v,
      attempts,
      ...(why ? { exonerated: why } : {}),
      ...(first?.message ? { message: first.message } : {}),
    });
  }
  return out;
}

export function verdictCounts(vs: TestVerdict[]): Record<Verdict, number> {
  const n: Record<Verdict, number> = { passed: 0, failed: 0, flaky: 0, skipped: 0, exonerated: 0 };
  for (const v of vs) n[v.verdict]++;
  return n;
}
