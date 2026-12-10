// Coupons: a code changes the total, or is refused with a reason.

const CODES = {
  SAVE10: { kind: 'percent', value: 10 },
  HALF: { kind: 'percent', value: 50, min: 3000 },
  MINUS500: { kind: 'fixed', value: 500 },
  FREESHIP: { kind: 'shipping' },
};

export function applyCoupon(total, code, { shippingFee = 0 } = {}) {
  const c = CODES[code?.toUpperCase?.() ?? ''];
  if (!c) return { total, error: 'unknown code' };
  if (c.min !== undefined && total < c.min) {
    return { total, error: `needs ${c.min} or more` };
  }
  if (c.kind === 'percent') {
    return { total: total - Math.floor((total * c.value) / 100) };
  }
  if (c.kind === 'fixed') {
    return { total: Math.max(0, total - c.value) };
  }
  return { total: total - shippingFee };
}
