// Amounts are integer minor units (cents, yen): no float drift in a bill.

/** "12.30" or "1,230" as minor units of a currency with `decimals` digits after the point */
export function parseAmount(text, decimals = 2) {
  const clean = String(text).replace(/[,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(clean)) throw new Error(`not an amount: ${text}`);
  const [whole, frac = ''] = clean.split('.');
  if (frac.length > decimals) throw new Error(`too many decimals: ${text}`);
  return Number(whole) * 10 ** decimals + Number(frac.padEnd(decimals, '0') || 0);
}

/** minor units as text: 1230 -> "12.30" (decimals 2), "1,230" (decimals 0) */
export function formatAmount(units, decimals = 2) {
  const sign = units < 0 ? '-' : '';
  const abs = Math.abs(units);
  const whole = Math.floor(abs / 10 ** decimals).toLocaleString('en-US');
  return decimals ? `${sign}${whole}.${String(abs % 10 ** decimals).padStart(decimals, '0')}` : `${sign}${whole}`;
}
