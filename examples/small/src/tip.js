// The tip on a bill: a percent of it, rounded up to a step (so nobody hunts for coins).

/** the tip in minor units: percent of the bill, rounded up to a multiple of step */
export function tipFor(bill, percent, step = 1) {
  if (bill < 0 || percent < 0) throw new Error('bill and percent must not be negative');
  const raw = (bill * percent) / 100;
  return Math.ceil(raw / step) * step;
}

/** the bill with its tip */
export const totalWithTip = (bill, percent, step = 1) => bill + tipFor(bill, percent, step);
