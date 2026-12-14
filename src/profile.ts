// PROCTOR_PROFILE=1: where a run of proctor spends its time, to stderr when it ends. Each mark is the
// time since the process started (performance.now(): node's own start-up is before the first).

import { performance } from 'node:perf_hooks';

const on = !!process.env.PROCTOR_PROFILE;
const marks: { label: string; ms: number }[] = [];

export const profiling = on;
export function mark(label: string): void {
  if (on) marks.push({ label, ms: performance.now() });
}

export function profileReport(): void {
  if (!on) return;
  const t = performance.nodeTiming;
  const lines = [`[profile] node bootstrap ${t.bootstrapComplete.toFixed(0)}ms`];
  let prev = 0;
  for (const m of marks) {
    lines.push(`[profile] ${m.ms.toFixed(0).padStart(6)}ms  +${(m.ms - prev).toFixed(0).padStart(5)}ms  ${m.label}`);
    prev = m.ms;
  }
  process.stderr.write(lines.join('\n') + '\n');
}
