// A Playwright reporter that writes TAP 14 as each test ends, with the test's file (`location`),
// so that the orchestrator knows a failure as soon as it happens instead of when the run's JUnit
// report is written (src/results.ts reads it as `tap`). Plain JavaScript, so that Playwright can
// load it from any project:
//
//   playwright test --reporter=<this file>
//
// Tests end in any order across workers, so each one is a top-level block of its own: its
// describe groups as subtests around it (the parser names the case by them), closed at once.
// A failed attempt that will be retried is not reported; the last attempt is.

const escape = (s) => String(s).replace(/\\/g, '\\\\').replace(/#/g, '\\#').replace(/\n/g, ' ');
const yamlString = (s) => JSON.stringify(String(s));
// eslint-disable-next-line no-control-regex
const plain = (s) => String(s ?? '').replace(/\u001b\[[0-9;]*m/g, '');

export default class TapReporter {
  constructor() {
    this.n = 0;
  }

  printsToStdio() {
    return true;
  }

  onBegin() {
    process.stdout.write('TAP version 14\n');
  }

  onTestEnd(test, result) {
    const outcome = test.outcome();
    if (outcome === 'unexpected' && result.retry < test.retries) return;
    // titlePath: ['', project, file, ...describes, title]
    const path = test.titlePath();
    const fileAt = path.findIndex((t) => t && test.location.file.endsWith(t));
    const names = path.slice(fileAt + 1);
    const groups = names.slice(0, -1);
    const title = names[names.length - 1] ?? test.title;
    this.n++;
    const ind = (d) => '    '.repeat(d);
    const d = groups.length;
    const y = [`duration_ms: ${result.duration}`, `location: ${yamlString(`${test.location.file}:${test.location.line}:${test.location.column}`)}`];
    const ok = outcome !== 'unexpected';
    if (!ok) {
      const err = result.error ?? result.errors?.[0];
      y.push(`error: ${yamlString(plain(err?.message ?? result.status).split('\n').find((l) => l.trim()) ?? result.status)}`);
      if (err?.stack) y.push('stack: |-', ...plain(err.stack).split('\n').map((l) => `  ${l}`));
    }
    const directive = outcome === 'skipped' ? ' # SKIP' : '';
    let out = groups.map((g, i) => `${ind(i)}# Subtest: ${escape(g)}\n`).join('');
    out += `${ind(d)}${ok ? 'ok' : 'not ok'} ${d ? 1 : this.n} - ${escape(title)}${directive}\n${ind(d)}  ---\n${y.map((l) => `${ind(d)}  ${l}\n`).join('')}${ind(d)}  ...\n`;
    for (let i = d - 1; i >= 0; i--) out += `${ind(i)}${ok ? 'ok' : 'not ok'} ${i ? 1 : this.n} - ${escape(groups[i])}\n${ind(i)}  ---\n${ind(i)}  type: 'suite'\n${ind(i)}  ...\n`;
    process.stdout.write(out);
  }

  onEnd() {
    process.stdout.write(`1..${this.n}\n`);
  }
}
