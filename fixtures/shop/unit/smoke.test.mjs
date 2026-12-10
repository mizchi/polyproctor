import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Cart } from '../src/cart.mjs';

// An early test that the cart and price tests now cover line for line.
test('a cart totals', () => {
  const c = new Cart();
  c.add('tea', 1200);
  assert.equal(c.total().total, 1820);
});
