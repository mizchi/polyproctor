import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Cart } from '../src/cart.mjs';

describe('cart', () => {
  test('adds the same sku to one line', () => {
    const c = new Cart();
    c.add('tea', 1200);
    c.add('tea', 1200, 2);
    assert.deepEqual(c.items, [{ sku: 'tea', price: 1200, qty: 3 }]);
    assert.equal(c.count(), 3);
  });

  test('setQty: 0 removes, a bad quantity or sku throws', () => {
    const c = new Cart();
    c.add('tea', 1200);
    c.setQty('tea', 4);
    assert.equal(c.count(), 4);
    assert.throws(() => c.setQty('tea', -1), RangeError);
    assert.throws(() => c.setQty('cup', 1), /no item/);
    c.setQty('tea', 0);
    assert.equal(c.items.length, 0);
  });

  test('total with a coupon', () => {
    const c = new Cart();
    c.add('cup', 2400, 2);
    assert.deepEqual(c.total('save10'), { sub: 4800, ship: 500, total: 5202, error: undefined });
  });
});
