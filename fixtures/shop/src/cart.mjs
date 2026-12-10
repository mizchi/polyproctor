// A cart of items; the page renders it, the unit tests drive it directly.

import { applyCoupon } from './coupon.mjs';
import { shipping, subtotal, tax } from './price.mjs';

export class Cart {
  constructor() {
    this.items = [];
  }

  add(sku, price, qty = 1) {
    const it = this.items.find((x) => x.sku === sku);
    if (it) it.qty += qty;
    else this.items.push({ sku, price, qty });
  }

  setQty(sku, qty) {
    if (!Number.isInteger(qty) || qty < 0) throw new RangeError(`bad quantity ${qty}`);
    if (qty === 0) return this.remove(sku);
    const it = this.items.find((x) => x.sku === sku);
    if (!it) throw new Error(`no item ${sku}`);
    it.qty = qty;
  }

  remove(sku) {
    this.items = this.items.filter((x) => x.sku !== sku);
  }

  count() {
    return this.items.reduce((a, x) => a + x.qty, 0);
  }

  total(code) {
    const sub = subtotal(this.items);
    const ship = shipping(sub);
    let total = sub + tax(sub) + ship;
    let error;
    if (code) ({ total, error } = applyCoupon(total, code, { shippingFee: ship }));
    return { sub, ship, total, error };
  }
}
