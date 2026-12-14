// Splitting a total between people: shares that add up to the total exactly.

/** n shares of total in minor units, the first ones a unit larger when it does not divide evenly */
export function split(total, people) {
  if (!Number.isInteger(people) || people < 1) throw new Error('people must be a positive integer');
  const base = Math.floor(total / people);
  const rest = total - base * people;
  return Array.from({ length: people }, (_, i) => base + (i < rest ? 1 : 0));
}

/** shares by weight (who ate more pays more), adding up to total: largest remainders get the leftover units */
export function splitByWeight(total, weights) {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (!(sum > 0)) throw new Error('weights must add up to more than 0');
  const exact = weights.map((w) => (total * w) / sum);
  const shares = exact.map(Math.floor);
  let left = total - shares.reduce((a, s) => a + s, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) if (left-- > 0) shares[i]++;
  return shares;
}
