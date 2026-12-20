// Reporters: the cases of every suite, whatever runner they came from (src/results.ts), written in
// the formats other tools read. A reporter gets the cases as they complete (onCase) and the run's
// end (end), so the streaming ones (dot, tap) can print while the run goes on.
//
//   tap     TAP 14: a subtest per suite, one per file, the cases inside, YAML with duration_ms
//   junit   JUnit / xUnit XML: a <testsuite> per suite and file, <testcase classname=file>
//   dot     one character per case (. F s *), the failures at the end
//   ctrf    CTRF JSON (ctrf.io), the cross-language JSON report
//   list    a line per case with its status and time, and a summary
//
// proctor retries failed tests itself (src/executor.ts), so a test can come several times, once per
// attempt (TestCase.attempt). The streaming reporters print every attempt; the reports and the
// summaries have one entry per test with its verdict (src/verdict.ts): flaky when it failed, then
// passed. JUnit writes the earlier failures of a flaky test as <flakyFailure>, and of one that failed
// every time as <rerunFailure> (Maven Surefire's rerun elements, which CI servers read); CTRF has
// its own flaky and retries fields.

import type { Status, TestCase } from './results.ts';
import { caseKey } from './verdict.ts';

/** a test's attempts as one case: the last attempt's status (passed for a flaky test), the failures before it */
interface Final extends TestCase {
  flaky?: boolean;
  /** failed attempts before the last */
  earlier: TestCase[];
}

/** one case per test (its attempts folded), in the order the tests first came */
export function finalCases(cs: TestCase[]): Final[] {
  const by = new Map<string, TestCase[]>();
  for (const c of cs) {
    const k = caseKey(c);
    by.set(k, [...(by.get(k) ?? []), c]);
  }
  return [...by.values()].map((xs) => {
    const sorted = [...xs].sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0));
    const last = sorted[sorted.length - 1];
    const failedBefore = sorted.slice(0, -1).filter((c) => c.status === 'failed');
    const flaky = last.status === 'passed' && failedBefore.length > 0;
    return { ...last, ...(flaky ? { flaky } : {}), earlier: failedBefore };
  });
}

export interface Reporter {
  onCase(c: TestCase): void;
  end(summary?: { wallMs?: number }): void;
}

export type ReporterName = 'tap' | 'junit' | 'dot' | 'ctrf' | 'list';
export const REPORTERS: ReporterName[] = ['tap', 'junit', 'dot', 'ctrf', 'list'];

export function reporter(name: ReporterName, write: (s: string) => void): Reporter {
  switch (name) {
    case 'tap':
      return collect((cs) => write(toTap(cs)));
    case 'junit':
      return collect((cs, s) => write(toJunit(cs, s)));
    case 'ctrf':
      return collect((cs, s) => write(toCtrf(cs, s)));
    case 'dot':
      return dot(write);
    case 'list':
      return list(write);
  }
}

function collect(done: (cases: TestCase[], summary: { wallMs?: number }) => void): Reporter {
  const cases: TestCase[] = [];
  return { onCase: (c) => cases.push(c), end: (s = {}) => done(cases, s) };
}

const counts = (cs: TestCase[]) => {
  const n: Record<Status | 'flaky', number> = { passed: 0, failed: 0, skipped: 0, todo: 0, flaky: 0 };
  for (const c of cs) n[(c as Final).flaky ? 'flaky' : c.status]++;
  return n;
};
const fullName = (c: TestCase) => c.name.join(' > ');
const where = (c: TestCase) => `${c.suite}${c.file ? ` ${c.file}` : ''}`;
/** suite -> file -> cases, in the order they came */
function grouped(cs: TestCase[]): Map<string, Map<string, TestCase[]>> {
  const g = new Map<string, Map<string, TestCase[]>>();
  for (const c of cs) {
    const s = g.get(c.suite) ?? new Map<string, TestCase[]>();
    const k = c.file ?? '';
    s.set(k, [...(s.get(k) ?? []), c]);
    g.set(c.suite, s);
  }
  return g;
}

// ---- TAP 14 ----

const tapEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/#/g, '\\#').replace(/\n/g, ' ');
const yamlString = (s: string) => (/^[\w .,:/@()-]*$/.test(s) && !/^\s|\s$|: /.test(s) ? s : JSON.stringify(s));

export function toTap(cs0: TestCase[]): string {
  const cs = finalCases(cs0);
  const out = ['TAP version 14'];
  const point = (indent: string, ok: boolean, n: number, desc: string, directive = '') => out.push(`${indent}${ok ? 'ok' : 'not ok'} ${n} - ${tapEscape(desc)}${directive}`);
  // the cases under a name prefix of length p, as subtests of their next name, in the order they came
  const emit = (cases: TestCase[], p: number, depth: number): boolean => {
    const ind = '    '.repeat(depth);
    let n = 0;
    let allOk = true;
    const keys: string[] = [];
    const groups = new Map<string, TestCase[]>();
    for (const c of cases) {
      const key = c.name.length > p + 1 ? `g:${c.name[p]}` : `c:${keys.length}`;
      if (!groups.has(key)) keys.push(key);
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    for (const key of keys) {
      const g = groups.get(key)!;
      n++;
      if (key.startsWith('g:')) {
        out.push(`${ind}# Subtest: ${tapEscape(g[0].name[p])}`);
        const ok = emit(g, p + 1, depth + 1);
        allOk &&= ok;
        point(ind, ok, n, g[0].name[p]);
        continue;
      }
      const c = g[0];
      const ok = c.status !== 'failed';
      allOk &&= ok;
      const dir = c.status === 'skipped' ? ` # SKIP${c.message ? ` ${tapEscape(c.message)}` : ''}` : c.status === 'todo' ? ` # TODO${c.message ? ` ${tapEscape(c.message)}` : ''}` : '';
      point(ind, ok, n, c.name[c.name.length - 1] ?? '', dir);
      const y: string[] = [];
      if (c.ms !== undefined) y.push(`duration_ms: ${+c.ms.toFixed(3)}`);
      const f = c as Final;
      if (f.flaky) y.push('flaky: true', `retries: ${c.attempt ?? 0}`, `first_error: ${yamlString(f.earlier[0]?.message ?? 'failed')}`);
      if (c.file) y.push(`location: ${yamlString(c.file)}`);
      if (c.status === 'failed' && c.message) y.push(`error: ${yamlString(c.message)}`);
      if (c.status === 'failed' && c.details) y.push('details: |-', ...c.details.split('\n').map((l) => `  ${l}`));
      if (y.length) out.push(`${ind}  ---`, ...y.map((l) => `${ind}  ${l}`), `${ind}  ...`);
    }
    out.push(`${ind}1..${n}`);
    return allOk;
  };
  // suite and file as the outer groups
  emit(cs.map((c) => ({ ...c, name: [c.suite, ...(c.file ? [c.file] : []), ...c.name] })), 0, 0);
  const n = counts(cs);
  out.push(`# tests ${cs.length}`, `# pass ${n.passed + n.flaky}`, `# fail ${n.failed}`, `# skipped ${n.skipped}`, `# todo ${n.todo}`, ...(n.flaky ? [`# flaky ${n.flaky}`] : []));
  return out.join('\n') + '\n';
}

// ---- JUnit / xUnit XML ----

// XML 1.0 allows no control characters but tab, LF and CR: they are dropped
// oxlint-disable-next-line no-control-regex
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const cdata = (s: string) => `<![CDATA[${s.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
const sec = (ms?: number) => ((ms ?? 0) / 1000).toFixed(3);

export function toJunit(cs0: TestCase[], summary: { wallMs?: number } = {}): string {
  const cs = finalCases(cs0);
  const n = counts(cs);
  const total = cs.reduce((a, c) => a + (c.ms ?? 0), 0);
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', `<testsuites name="proctor" tests="${cs.length}" failures="${n.failed}" errors="0" skipped="${n.skipped + n.todo}" time="${sec(summary.wallMs ?? total)}">`];
  for (const [suite, files] of grouped(cs))
    for (const [file, cases] of files) {
      const m = counts(cases);
      const name = file ? `${suite} ${file}` : suite;
      out.push(`  <testsuite name="${xml(name)}"${file ? ` file="${xml(file)}"` : ''} tests="${cases.length}" failures="${m.failed}" errors="0" skipped="${m.skipped + m.todo}" time="${sec(cases.reduce((a, c) => a + (c.ms ?? 0), 0))}">`);
      for (const c of cases as Final[]) {
        const attrs = `classname="${xml(file || suite)}" name="${xml(fullName(c))}" time="${sec(c.ms)}"${file ? ` file="${xml(file)}"` : ''}`;
        const body: string[] = [];
        if (c.status === 'failed') body.push(`      <failure message="${xml(c.message ?? 'failed')}">${cdata(c.details ?? c.message ?? '')}</failure>`);
        const tag = c.flaky ? 'flakyFailure' : 'rerunFailure';
        // Surefire: the attempts before the last; for a test that failed every time, the failure above is the last attempt
        for (const e of c.status === 'failed' || c.flaky ? c.earlier : []) body.push(`      <${tag} message="${xml(e.message ?? 'failed')}">${e.details ? `<stackTrace>${cdata(e.details)}</stackTrace>` : ''}</${tag}>`);
        if (c.status === 'skipped' || c.status === 'todo') body.push(`      <skipped${c.message || c.status === 'todo' ? ` message="${xml(c.message ?? 'todo')}"` : ''}/>`);
        if (c.output) body.push(`      <system-out>${cdata(c.output)}</system-out>`);
        out.push(body.length ? `    <testcase ${attrs}>\n${body.join('\n')}\n    </testcase>` : `    <testcase ${attrs}/>`);
      }
      out.push('  </testsuite>');
    }
  out.push('</testsuites>');
  return out.join('\n') + '\n';
}

// ---- CTRF ----

export function toCtrf(cs0: TestCase[], summary: { wallMs?: number } = {}): string {
  const cs = finalCases(cs0);
  const n = counts(cs);
  const starts = cs.flatMap((c) => (c.startedAt !== undefined ? [c.startedAt] : []));
  const start = starts.length ? Math.min(...starts) : 0;
  const stop = summary.wallMs !== undefined && start ? start + summary.wallMs : starts.length ? Math.max(...cs.map((c) => (c.startedAt ?? start) + (c.ms ?? 0))) : 0;
  return (
    JSON.stringify(
      {
        reportFormat: 'CTRF',
        specVersion: '0.0.0',
        results: {
          tool: { name: 'proctor' },
          summary: { tests: cs.length, passed: n.passed + n.flaky, failed: n.failed, skipped: n.skipped, pending: 0, other: n.todo, start, stop },
          tests: cs.map((c) => ({
            name: c.name[c.name.length - 1],
            status: c.status === 'todo' ? 'other' : c.status,
            duration: Math.round(c.ms ?? 0),
            ...(c.startedAt !== undefined ? { start: c.startedAt } : {}),
            ...(c.file ? { filePath: c.file } : {}),
            suite: [c.suite, ...c.name.slice(0, -1)],
            ...(c.message ? { message: c.message } : {}),
            ...(c.details ? { trace: c.details } : {}),
            ...(c.output ? { stdout: c.output.split('\n') } : {}),
            ...(c.attempt ? { retries: c.attempt } : {}),
            ...(c.flaky ? { flaky: true } : {}),
          })),
        },
      },
      null,
      2,
    ) + '\n'
  );
}

// ---- dot, list ----

function failures(cs0: TestCase[]): string {
  const cs = finalCases(cs0);
  const f = cs.filter((c) => c.status === 'failed');
  const fl = cs.filter((c) => c.flaky);
  return (
    (f.length ? `\nfailures:\n${f.map((c, i) => `  ${i + 1}) ${where(c)} ${fullName(c)}${c.attempt ? ` (all ${c.attempt + 1} attempts)` : ''}\n     ${(c.message ?? '').split('\n')[0]}`).join('\n')}\n` : '') +
    (fl.length ? `\nflaky (failed, then passed on a retry):\n${fl.map((c, i) => `  ${i + 1}) ${where(c)} ${fullName(c)} (attempt ${(c.attempt ?? 0) + 1})\n     ${(c.earlier[0]?.message ?? '').split('\n')[0]}`).join('\n')}\n` : '')
  );
}
const summaryLine = (cs0: TestCase[], wallMs?: number) => {
  const cs = finalCases(cs0);
  const n = counts(cs);
  return `${cs.length} tests: ${n.passed} passed, ${n.failed} failed, ${n.flaky ? `${n.flaky} flaky, ` : ''}${n.skipped} skipped${n.todo ? `, ${n.todo} todo` : ''}${wallMs !== undefined ? ` in ${(wallMs / 1000).toFixed(1)}s` : ''}\n`;
};

function dot(write: (s: string) => void): Reporter {
  const cs: TestCase[] = [];
  let col = 0;
  return {
    onCase(c) {
      cs.push(c);
      write(c.status === 'passed' ? '.' : c.status === 'failed' ? 'F' : c.status === 'skipped' ? 's' : '*');
      if (++col % 80 === 0) write('\n');
    },
    end(s = {}) {
      write(`${col % 80 ? '\n' : ''}${failures(cs)}${summaryLine(cs, s.wallMs)}`);
    },
  };
}

function list(write: (s: string) => void): Reporter {
  const cs: TestCase[] = [];
  const mark: Record<Status, string> = { passed: 'ok  ', failed: 'FAIL', skipped: 'skip', todo: 'todo' };
  return {
    onCase(c) {
      cs.push(c);
      write(`${mark[c.status]} ${where(c)} ${fullName(c)}${c.ms !== undefined ? ` (${c.ms < 1000 ? `${c.ms.toFixed(0)}ms` : `${(c.ms / 1000).toFixed(2)}s`})` : ''}${c.attempt ? ` [retry ${c.attempt}]` : ''}\n`);
    },
    end(s = {}) {
      write(`${failures(cs)}${summaryLine(cs, s.wallMs)}`);
    },
  };
}
