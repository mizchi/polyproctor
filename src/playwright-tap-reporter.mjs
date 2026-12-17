// A Playwright reporter that writes TAP 14 as each test ends, with the test's file (`location`),
// so that the orchestrator knows a failure as soon as it happens instead of when the run's JUnit
// report is written (src/results.ts reads it as `tap`). Plain JavaScript, so that Playwright can
// load it from any project:
//
//   playwright test --reporter=<this file>
//
// Tests end in any order across workers, so each one is a top-level block of its own: its
// describe groups as subtests around it (the parser names the case by them), closed at once.
// A failed attempt that will be retried is not reported; the last attempt is. A file that does not
// load is a failed point named after it (Playwright runs no test then). At proctor's gate
// (src/playwright-gate.mjs) the batch waits, before its tests run, for the other batches' files to
// load, and when one did not, writes each of its tests as one that did not run and ends.

import { relative } from 'node:path';
import { begun, Gate, whyNot } from './playwright-gate.mjs';

const escape = (s) => String(s).replace(/\\/g, '\\\\').replace(/#/g, '\\#').replace(/\n/g, ' ');
const yamlString = (s) => JSON.stringify(String(s));
// eslint-disable-next-line no-control-regex
const plain = (s) => String(s ?? '').replace(/\u001b\[[0-9;]*m/g, '');

export default class TapReporter {
  constructor() {
    this.n = 0;
    this.gate = new Gate();
    // the errors before onBegin (Playwright's v2 reporters get them as they come): after its header
    this.early = [];
  }

  version() {
    return 'v2';
  }

  printsToStdio() {
    return true;
  }

  onConfigure(config) {
    this.config = config;
    this.gate.onConfigure(config);
  }

  onBegin(a, b) {
    const [config, suite] = begun(this, a, b);
    process.stdout.write('TAP version 14\n');
    this.rootDir = config?.rootDir;
    const early = this.early;
    this.early = undefined;
    for (const e of early) this.onError(e);
    const n = this.gate.onBegin(config, suite);
    if (!n) return;
    for (const t of suite.allTests()) this.point(t, { duration: 0 }, 'skipped', whyNot(n));
    process.stdout.write(`1..${this.n}\n`);
    this.gate.stop();
  }

  onError(error) {
    if (this.early) {
      this.gate.onError(error);
      this.early.push(error);
      return;
    }
    this.gate.onError(error);
    const at = error?.location;
    if (!at?.file) return;
    this.n++;
    const y = [`duration_ms: 0`, `location: ${yamlString(`${at.file}:${at.line}:${at.column}`)}`, `error: ${yamlString(plain(error.message).split('\n').find((l) => l.trim()) ?? 'error')}`];
    if (error.stack) y.push('stack: |-', ...plain(error.stack).split('\n').map((l) => `  ${l}`));
    process.stdout.write(`not ok ${this.n} - ${escape(this.rootDir ? relative(this.rootDir, at.file) : at.file)}\n  ---\n${y.map((l) => `  ${l}\n`).join('')}  ...\n`);
  }

  onTestEnd(test, result) {
    const outcome = test.outcome();
    if (outcome === 'unexpected' && result.retry < test.retries) return;
    this.point(test, result, outcome === 'skipped' ? 'skipped' : outcome === 'unexpected' ? 'failed' : 'passed');
  }

  /** a test's point: passed, failed or skipped (why: the reason of a skip) */
  point(test, result, status, why) {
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
    const ok = status !== 'failed';
    if (!ok) {
      const err = result.error ?? result.errors?.[0];
      y.push(`error: ${yamlString(plain(err?.message ?? result.status).split('\n').find((l) => l.trim()) ?? result.status)}`);
      if (err?.stack) y.push('stack: |-', ...plain(err.stack).split('\n').map((l) => `  ${l}`));
    }
    const directive = status === 'skipped' ? (why ? ` # SKIP ${escape(why)}` : ' # SKIP') : '';
    let out = groups.map((g, i) => `${ind(i)}# Subtest: ${escape(g)}\n`).join('');
    out += `${ind(d)}${ok ? 'ok' : 'not ok'} ${d ? 1 : this.n} - ${escape(title)}${directive}\n${ind(d)}  ---\n${y.map((l) => `${ind(d)}  ${l}\n`).join('')}${ind(d)}  ...\n`;
    for (let i = d - 1; i >= 0; i--) out += `${ind(i)}${ok ? 'ok' : 'not ok'} ${i ? 1 : this.n} - ${escape(groups[i])}\n${ind(i)}  ---\n${ind(i)}  type: 'suite'\n${ind(i)}  ...\n`;
    process.stdout.write(out);
  }

  onEnd(result) {
    this.gate.onEnd(result);
    process.stdout.write(`1..${this.n}\n`);
  }

  onExit() {
    this.gate.onExit();
  }
}
