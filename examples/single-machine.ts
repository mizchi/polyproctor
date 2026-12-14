// Practical cases on one machine, evaluated on the planner's model.
//   node examples/single-machine.ts
// The durations are assumptions written next to each case, not measurements.
// A batch asks for its average busy workers x the suite's cores per busy worker
// (1 unless the case says otherwise); PROCTOR_EXAMPLE_DEMAND=workers uses the old
// model (k cores per batch). A service startup is pure waiting (no CPU), see
// notes/patterns.md for what that leaves out.

import { planOptimized } from '../src/planner.ts';
import { planGantt } from '../src/report.ts';
import type { Compared } from './lib.ts';
import { compare, compareTable, context, lognormal, rng } from './lib.ts';

const rows: [string, Compared][] = [];
const gantts: [string, string][] = [];

// ---- A. Web monorepo: vitest + Playwright against a docker compose stack + pytest without xdist (4 cores)
// stack = `docker compose up --wait` (image pull + health checks: waiting, not CPU)
function web(stackMs: number, playwrightWeight = 1) {
  return context(
    4,
    [
      { name: 'vitest', units: lognormal(300, 150, 1.0, 1), overheadMs: 2000, defaultWorkers: 3 },
      { name: 'playwright', units: lognormal(40, 3000, 0.7, 2), overheadMs: 2500, defaultWorkers: 2, services: ['stack', 'browser'], cpuWeight: playwrightWeight },
      { name: 'pytest', units: lognormal(120, 400, 0.9, 3), overheadMs: 1500, maxWorkers: 1 },
    ],
    { stack: stackMs, browser: 300 },
  );
}
rows.push(['A1 web, stack ready in 30s', compare(web(30_000))]);
rows.push(['A2 web, stack ready in 90s (cold image pull)', compare(web(90_000))]);
rows.push(['A3 A1 with heavy pages: a Playwright worker + its renderer use 1.5 cores', compare(web(30_000, 1.5))]);
gantts.push(['A1 optimized (admit searched)', planGantt(planOptimized(web(30_000), { admitFactors: [1, 1.5, 2, Infinity] }))]);

// ---- B. Integration tests on a database (8 cores)
// pytest-integration has no xdist; every invocation needs a database of its own
// (`per-batch`). capacity = how many databases exist (template clones, schemas).
function db(databases: number) {
  return context(
    8,
    [
      { name: 'pytest-int', units: lognormal(80, 2000, 0.6, 4), overheadMs: 3000, maxWorkers: 1, resources: { postgres: 'per-batch' } },
      { name: 'go', units: lognormal(40, 3000, 0.8, 5), overheadMs: 1500, defaultWorkers: 8 },
      { name: 'vitest', units: lognormal(200, 200, 1.0, 6), overheadMs: 2000, defaultWorkers: 7 },
    ],
    {},
    [{ name: 'postgres', capacity: databases }],
  );
}
for (const n of [1, 2, 4]) rows.push([`B${n === 1 ? 1 : n === 2 ? 2 : 3} DB integration, ${n} database${n > 1 ? 's' : ''}`, compare(db(n))]);

// ---- C. Mobile: jest + Detox-style E2E on emulators (8 cores)
// emulator = boot until the device answers; devices = emulators that fit in memory (`per-worker`).
// overhead 10s per invocation = install the app on the device(s).
function mobile(bootMs: number, devices: number) {
  return context(
    8,
    [
      { name: 'jest', units: lognormal(400, 120, 1.0, 7), overheadMs: 3000, defaultWorkers: 7 },
      { name: 'detox', units: lognormal(30, 25_000, 0.5, 8), overheadMs: 10_000, defaultWorkers: 1, services: ['emulator'], resources: { device: 'per-worker' } },
    ],
    { emulator: bootMs },
    [{ name: 'device', capacity: devices }],
  );
}
rows.push(['C1 mobile, cold boot 90s, 1 device', compare(mobile(90_000, 1))]);
rows.push(['C2 mobile, cold boot 90s, 3 devices', compare(mobile(90_000, 3))]);
rows.push(['C3 mobile, snapshot boot 15s, 3 devices', compare(mobile(15_000, 3))]);

// ---- D. Agentic E2E (npm e2e) next to deterministic suites (4 cores)
// model-api: concurrent agent sessions the API quota allows (`per-worker`).
// a journey takes ~60s when agent.act calls the model, ~6s when it replays from the cache.
function agentic(hitRate: number, quota: number, agentWeight = 1) {
  const r = rng(9);
  const journeys = lognormal(20, 60_000, 0.4, 10).map((ms) => (r() < hitRate ? Math.round(ms / 10) : ms));
  return context(
    4,
    [
      { name: 'e2e', units: journeys, overheadMs: 3000, defaultWorkers: 2, resources: { 'model-api': 'per-worker' }, cpuWeight: agentWeight },
      { name: 'playwright', units: lognormal(30, 2000, 0.7, 11), overheadMs: 2500, defaultWorkers: 2 },
      { name: 'vitest', units: lognormal(150, 150, 1.0, 12), overheadMs: 2000, defaultWorkers: 3 },
    ],
    {},
    [{ name: 'model-api', capacity: quota }],
  );
}
rows.push(['D1 agentic, no cache hits, quota 2', compare(agentic(0, 2))]);
rows.push(['D2 agentic, no cache hits, quota 4', compare(agentic(0, 4))]);
rows.push(['D3 agentic, 90% replayed from cache, quota 2', compare(agentic(0.9, 2))]);
rows.push(['D4 D2, an agent worker uses 0.15 cores (it waits for the model)', compare(agentic(0, 4, 0.15))]);

// ---- E. A suite that cannot be split (Playwright `lock` / serial group / shared global state) (4 cores)
function rigid() {
  return context(4, [
    { name: 'serial', units: [8000, 8000, 8000, 8000, 8000, 8000], overheadMs: 2000, maxWorkers: 1, splittable: false },
    { name: 'vitest', units: lognormal(200, 200, 1.0, 13), overheadMs: 2000, defaultWorkers: 3 },
    { name: 'go', units: lognormal(30, 2500, 0.8, 14), overheadMs: 1500, defaultWorkers: 4 },
  ]);
}
rows.push(['E1 one serial suite of 48s + the rest', compare(rigid())]);
gantts.push(['E1 all at once vs optimized', planGantt(planOptimized(rigid(), { admitFactors: [1, 1.5, 2, Infinity] }))]);

console.log(compareTable(rows));
for (const [label, g] of gantts) console.log(`\n${label}\n\n\`\`\`\n${g}\n\`\`\``);
