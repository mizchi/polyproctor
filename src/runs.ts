// The runs' directories in a state (.proctor/<config>/runs/<run id>/: the plan, the result, the
// cases, the trace, each batch's output and coverage). The history, the coverage map and the results
// database keep what a run taught, so an old run's directory is only there to look at again.

import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** a run's directory name: the time it started (ISO, `:` and `.` as `-`), then its strategy */
const RUN_ID = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-/;

/**
 * --keep-runs N: the N newest runs' directories stay, the older ones go; what is not a run's (no
 * run id for its name) stays. Returns the names removed, oldest first.
 */
export function pruneRuns(runs: string, keep: number): string[] {
  if (!(keep >= 1) || !existsSync(runs)) return [];
  const old = readdirSync(runs, { withFileTypes: true })
    .filter((d) => d.isDirectory() && RUN_ID.test(d.name))
    .map((d) => d.name)
    .sort()
    .slice(0, -keep);
  for (const d of old) rmSync(join(runs, d), { recursive: true, force: true });
  return old;
}
