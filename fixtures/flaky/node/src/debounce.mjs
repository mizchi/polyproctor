// The work a debounced handler does finishes 5-15ms after the input; the test waits until the
// deadline. With 12ms the work is late 30% of the time: a timing race. probes/flaky-sim.ts raises
// the deadline at some run (the fix).
export const DEADLINE_MS = 12;

export function debounced(work) {
  return new Promise((resolve) => setTimeout(() => resolve(work()), 5 + Math.random() * 10));
}
