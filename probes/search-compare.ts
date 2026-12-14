// Stage 3 check of the solver survey: what the wider search (src/search.ts) finds, against the old
// one (planOptimized), on the histories and units of the benches, by simulated makespan. Each row
// adds one generator to the ones above it; "descent" alone must give the old search's plan.
// The search runs with margin 0 (it takes the best plan, however small its gain): the raw search.
//
//   node probes/search-compare.ts <dir with the run dirs of one bench> <history.json>
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { adapterFor } from '../src/adapters.ts';
import { History } from '../src/history.ts';
import type { Config } from '../src/model.ts';
import { planOptimized } from '../src/planner.ts';
import type { PlanContext } from '../src/planner.ts';
import type { RecordedPlan } from '../src/replay.ts';
import { unitsOfPlans } from '../src/replay.ts';
import type { Generator } from '../src/search.ts';
import { planSearch } from '../src/search.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const [dir, historyPath] = process.argv.slice(2);
const config = JSON.parse(readFileSync(join(root, 'proctor.config.json'), 'utf8')) as Config;
const history = new History(historyPath);
const est = history.estimates(config, (s) => s, (s) => adapterFor(config.suites.find((x) => x.name === s)!.adapter, root).perUnitOverheadPriorMs);
const plans = readdirSync(dir).filter((d) => !d.includes('-driver-') && existsSync(join(dir, d, 'plan.json'))).map((d) => JSON.parse(readFileSync(join(dir, d, 'plan.json'), 'utf8')) as RecordedPlan);
const ctx: PlanContext = { config, units: unitsOfPlans(plans), est, demand: 'busy' };
const shapes = (sh: Record<string, { m: number; k: number }>) => config.suites.map((s) => `${s.name} ${sh[s.name].m}x${sh[s.name].k}`).join(', ');
const steps: Generator[][] = [['descent'], ['descent', 'perotin-sun'], ['descent', 'perotin-sun', 'rank'], ['descent', 'perotin-sun', 'rank', 'sgs-fbi'], ['descent', 'perotin-sun', 'rank', 'sgs-fbi', 'random-keys'], ['descent', 'perotin-sun', 'rank', 'sgs-fbi', 'random-keys', 'insertion']];
for (const admit of [[1], [1, 1.5, 2, Infinity]]) {
  const old = planOptimized(ctx, { admitFactors: admit });
  console.log(`\nadmission ${admit.length === 1 ? 'rigid (1C)' : 'searched (1, 1.5, 2, inf x C)'}; old search: ${(old.estMakespanMs / 1000).toFixed(2)}s (${shapes(old.search.shapes)}; ${old.search.priority}, ${old.search.admitFactor}C; ${old.search.evaluations} evaluations)`);
  console.log('| generators | simulated | shapes; admission | found by | evaluations | ms |\n|---|---:|---|---|---:|---:|');
  for (const g of steps) {
    const t0 = performance.now();
    const p = planSearch(ctx, { admitFactors: admit, generators: g, margin: 0 });
    console.log(`| ${g.join(' + ')} | ${(p.estMakespanMs / 1000).toFixed(2)}s | ${shapes(p.search.shapes)}; ${p.search.admitFactor}C | ${p.search.generator} | ${p.search.evaluations} | ${(performance.now() - t0).toFixed(0)} |`);
  }
}
