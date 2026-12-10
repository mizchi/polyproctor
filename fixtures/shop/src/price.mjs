// Prices in yen, integers. Shared by the page (app.mjs) and the unit tests.

export function subtotal(items) {
  let sum = 0;
  for (const it of items) sum += it.price * it.qty;
  return sum;
}

export function tax(amount, rate = 0.1) {
  if (rate < 0) throw new RangeError('negative tax rate');
  return Math.floor(amount * rate);
}

export function shipping(amount) {
  if (amount >= 5000) return 0;
  return 500;
}
