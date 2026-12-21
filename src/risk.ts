// How likely a test is to fail, learned from what earlier runs did after changes to the lines it
// runs (src/affected.ts keeps the history in the coverage map, and selects the tests a change
// touches).
//
// Every recorded run is an observation per test that ran: why it ran (a change touched lines it
// ran, its test file changed, it failed last time, an input no coverage names changed, or nothing
// touched it) and whether it failed. A test that a change touched counts at three levels: the
// (changed line, test) pair, the line by its text in its file, so that it holds while the line
// stays as it was; the (file, test) pair; and the test. The estimate for a new change falls back
// from the narrowest level that has seen anything to the wider ones, each a beta prior on the next:
//
//   p(test)        = (f + A p(kind)) / (n + A)      p(kind): every test's rate for that reason
//   p(file, test)  = (f + A p(test)) / (n + A)
//   p(line, test)  = (f + A p(file, test)) / (n + A)
//
// and a test that touches several changed lines takes the largest. A changed line's chance to break
// a test that runs it is shared by the tests that run it (§99): of n of them, each takes
//
//   p(kind, n)     = 1 - (1 - p1)^(1/n)             p1: the chance that one of them fails
//
// so that the n together fail with p1 whatever n is, and a line every test runs (a helper all go
// through) makes none of them likely, where a line one test runs (the branch a fix added) makes that
// one as likely as p1. p1 is learned by the changed line: of the lines a run's tests ran, those that
// a failing test ran (decayed by the run). Of ppr's own changes (§97's twelve fixes undone, §95's
// eleven mutants), the touched tests that failed were 0.39 of those whose rarest changed line one
// test ran, 0.07 at 4-8 tests, 0.002 past 128: about p1 / n. Counts decay by DECAY at each
// new observation of the same key, so that a line that stopped breaking things cools down. A test
// that fails with nothing touching it (flaky, or broken by something coverage does not see) keeps
// its own rate, a floor under the rest. When a run records a file's new text, the history of each
// changed line moves to its new text along the diff (carryLines), so that a line stays risky after
// the change that made it so is committed.

export interface Tally {
  /** observations, decayed */
  n: number;
  /** failures among them, decayed */
  f: number;
}

export type RiskKind = 'line' | 'unit' | 'again' | 'input' | 'idle';

export interface RiskHistory {
  /** per reason: every test's rate (idle: decayed once a run, which reports hundreds of them) */
  kinds: Partial<Record<RiskKind, Tally>>;
  /** per test, when a change touched lines it ran */
  tests: Record<string, Tally>;
  /** per test, when nothing touched it */
  idle: Record<string, Tally>;
  /** per (file, test) */
  files: Record<string, Tally>;
  /** per (file, line text, test) */
  lines: Record<string, Tally>;
  /** per changed line a run's tests ran: whether a test that ran it failed (decayed by the run, §99) */
  changed?: Tally;
}

/** a changed line a test ran, by its text as the test ran it */
export interface Touch {
  file: string;
  text: string;
}

export interface Observation {
  /** testKey */
  test: string;
  kind: RiskKind;
  touched: Touch[];
  failed: boolean;
}

export const DECAY = 0.9;
/** prior weight, in observations */
export const A = 2;
/**
 * before anything is seen: the rate for each reason. idle, a test's with nothing touching it: ppr's
 * own suite learned 0.00044 over its runs, and none of 1847 untouched tests failed in §97's twelve
 * fixes undone; at 0.01, a file of 26 untouched tests (0.23) outranked one whose rare changed lines
 * its tests ran, now that a line's chance is shared (§99)
 */
export const PRIOR: Record<RiskKind, number> = { line: 0.3, unit: 0.3, again: 0.5, input: 0.2, idle: 0.001 };
/** a test's own rate with nothing touching it takes this many observations to move from every test's */
const IDLE_WEIGHT = 10;

export const emptyHistory = (): RiskHistory => ({ kinds: {}, tests: {}, idle: {}, files: {}, lines: {} });
export const testKey = (suite: string, unit: string, name: string[]) => [suite, unit, ...name].join('\0');
/** a changed line, by its file and text (the tests that ran it are counted by this) */
export const touchKey = (t: Touch) => `${t.file}\0${t.text.trim()}`;
const fileKey = (file: string, test: string) => `${file}\0\0${test}`;
const lineKey = (t: Touch, test: string) => `${t.file}\0${t.text.trim()}\0${test}`;

const add = (t: Tally | undefined, failed: boolean): Tally => ({ n: (t?.n ?? 0) * DECAY + 1, f: (t?.f ?? 0) * DECAY + (failed ? 1 : 0) });
// a weight of Infinity: the level says nothing of its own, its prior stands
const smooth = (t: Tally | undefined, prior: number, a = A) => (a === Infinity ? prior : ((t?.f ?? 0) + a * prior) / ((t?.n ?? 0) + a));

/** Count a run's observations. */
export function observe(h: RiskHistory, obs: Observation[]): RiskHistory {
  let idleN = 0;
  let idleF = 0;
  // each changed line the run's tests ran: whether one of them failed
  const changed = new Map<string, boolean>();
  for (const o of obs) {
    if (o.kind === 'idle') {
      h.idle[o.test] = add(h.idle[o.test], o.failed);
      idleN++;
      if (o.failed) idleF++;
      continue;
    }
    h.kinds[o.kind] = add(h.kinds[o.kind], o.failed);
    if (o.kind !== 'line') continue;
    for (const t of o.touched) changed.set(touchKey(t), (changed.get(touchKey(t)) ?? false) || o.failed);
    h.tests[o.test] = add(h.tests[o.test], o.failed);
    for (const f of new Set(o.touched.map((t) => t.file))) h.files[fileKey(f, o.test)] = add(h.files[fileKey(f, o.test)], o.failed);
    for (const k of new Set(o.touched.map((t) => lineKey(t, o.test)))) h.lines[k] = add(h.lines[k], o.failed);
  }
  // every test's rate with nothing touching it, the prior of each test's own: by the run, not by the
  // observation (decayed by the observation, a run's hundreds would leave only its last few)
  if (idleN) {
    const t = h.kinds.idle;
    h.kinds.idle = { n: (t?.n ?? 0) * DECAY + idleN, f: (t?.f ?? 0) * DECAY + idleF };
  }
  // so are the changed lines (a run's change has tens of them)
  if (changed.size) {
    const t = h.changed;
    h.changed = { n: (t?.n ?? 0) * DECAY + changed.size, f: (t?.f ?? 0) * DECAY + [...changed.values()].filter(Boolean).length };
  }
  return h;
}

/**
 * A changed line's history follows it to its new text (lines are keyed by text): pairs of (old
 * text, new text) in a file, from a diff of the file as the tests last ran it and as they run it
 * now. A key the new text already has stays as it is.
 */
export function carryLines(h: RiskHistory, file: string, pairs: [string, string][]): void {
  const to = new Map<string, string>();
  for (const [a, b] of pairs) if (a.trim() && a.trim() !== b.trim()) to.set(a.trim(), b.trim());
  if (!to.size) return;
  const prefix = `${file}\0`;
  for (const [k, t] of Object.entries(h.lines)) {
    if (!k.startsWith(prefix)) continue;
    const rest = k.slice(prefix.length);
    const i = rest.indexOf('\0');
    const text = to.get(rest.slice(0, i));
    if (text === undefined) continue;
    const nk = `${prefix}${text}\0${rest.slice(i + 1)}`;
    h.lines[nk] ??= { ...t };
  }
}

/** levels: how far the estimate may narrow (for comparing the levels; default all of them) */
export type RiskLevel = 'kind' | 'test' | 'file' | 'line';
/** each level's prior weight A, in observations (default A); Infinity leaves the level out (probes/fail-first-priors.ts) */
export type RiskWeights = Partial<Record<'test' | 'file' | 'line', number>>;

/** a chance shared by n: each one's, such that the n together come to p (1 - (1 - p)^(1/n)) */
export const spread = (p: number, n: number) => (n <= 1 ? p : 1 - (1 - p) ** (1 / n));

/**
 * The chance that a test fails, for this reason and these changed lines it ran. ranBy: how many
 * tests ran a changed line (default 1: the line's whole chance; src/affected.ts counts them).
 */
export function riskOf(
  h: RiskHistory | undefined,
  test: string,
  kind: RiskKind,
  touched: Touch[] = [],
  level: RiskLevel = 'line',
  w: RiskWeights = {},
  ranBy: (t: Touch) => number = () => 1,
): number {
  const hist = h ?? emptyHistory();
  // its own rate, from every test's (PRIOR.idle until a run is seen): else a file of many tests no
  // change touches outranks one the change touches, by the prior alone (§84)
  const idle = smooth(hist.idle[test], smooth(hist.kinds.idle, PRIOR.idle), IDLE_WEIGHT);
  if (kind === 'idle') return idle;
  if (kind !== 'line') return Math.max(idle, smooth(hist.kinds[kind], PRIOR[kind]));
  // a changed line's chance, by the line (§99): shared by the tests that ran it
  const p1 = smooth(hist.changed, PRIOR.line);
  if (!touched.length) return Math.max(idle, level === 'kind' ? p1 : smooth(hist.tests[test], p1, w.test));
  let p = 0;
  for (const t of touched) {
    const pk = spread(p1, ranBy(t));
    const pt = smooth(hist.tests[test], pk, w.test);
    const pf = smooth(hist.files[fileKey(t.file, test)], pt, w.file);
    p = Math.max(p, level === 'kind' ? pk : level === 'test' ? pt : level === 'file' ? pf : smooth(hist.lines[lineKey(t, test)], pf, w.line));
  }
  return Math.max(idle, p);
}

/** P(at least one fails), independent */
export const anyFails = (ps: number[]) => 1 - ps.reduce((a, p) => a * (1 - p), 1);
