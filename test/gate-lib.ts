// What the gate tests share (test/gate*.test.ts, split so that no one file holds up the run: §85)

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Adapter } from '../src/adapters.ts';
import { adapterFor } from '../src/adapters.ts';
import { execute } from '../src/executor.ts';
import { History } from '../src/history.ts';
import type { Config, Plan, SuiteSpec } from '../src/model.ts';
import { tempDir } from './tmp.ts';

export const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
export const hasCargo = spawnSync('cargo', ['--version']).status === 0;
export const hasPytest = spawnSync('python3', ['-c', 'import pytest']).status === 0;
export const hasPlaywright = existsSync(join(root, 'node_modules', '.bin', 'playwright'));

export function files(fs: Record<string, string>): string {
  const dir = tempDir('proctor-gate-');
  for (const [f, text] of Object.entries(fs)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}

/** a suite's units in batches of their own, all at once (or one after another), through the executor (with its gate) */
export async function inBatches(dir: string, suite: SuiteSpec, batches: string[][], strategy: 'parallel' | 'sequential' = 'parallel', more: Partial<Parameters<typeof execute>[0]> = {}) {
  const config: Config = { cores: batches.length, services: [], suites: [suite] };
  const plan = {
    strategy,
    cores: batches.length,
    admitCores: batches.length,
    batches: batches.map((us, i) => ({ id: `b${i}`, suite: suite.name, units: us.map((path) => ({ suite: suite.name, path })), workers: 1, estMs: 100 })),
    schedule: [],
    estMakespanMs: 0,
    lowerBound: {},
  } as unknown as Plan;
  const runDir = join(dir, 'run');
  const r = await execute({
    root: dir, runId: 'r', runDir, config, plan, history: new History(join(dir, 'history.json')), adapters: new Map<string, Adapter>([[suite.name, adapterFor(suite, root)]]),
    variant: (s) => s, learn: false, env: {}, log: () => {}, measureCpu: false, ...more,
  } as Parameters<typeof execute>[0]);
  const gate = join(runDir, 'gates', suite.name);
  const read = (f: string) => (existsSync(join(gate, f)) ? readFileSync(join(gate, f), 'utf8') : undefined);
  return {
    batches: r.batches.map((b) => ({ code: b.code, cases: (b.cases ?? []).map((c) => `${c.file} ${c.name.join('::')} ${c.status}${c.status === 'skipped' && c.message ? `: ${c.message}` : ''}`) })),
    runs: r.batches,
    gate: read('exit'),
    // the batches the gate looked at for the others (when they gate themselves)
    covers: read('gate.json') && JSON.parse(read('gate.json')!).covers,
    out: read('out.txt') ?? '',
  };
}
