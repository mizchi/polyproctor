// Fixed amount of CPU work, calibrated by gen.mjs: 153274 iterations ~ 1ms on the
// machine that generated it. Under contention it takes longer, like real work.
// PROCTOR_BURN_SCALE=0 removes the work, leaving only the runner and driver overhead.
export function burn(ms: number) {
  let x = 1;
  const n = ms * 153274 * Number(process.env.PROCTOR_BURN_SCALE ?? 1);
  for (let i = 0; i < n; i++) x += Math.sqrt(x + i);
  return x;
}
