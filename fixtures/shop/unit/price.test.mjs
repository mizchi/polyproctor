import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shipping, subtotal, tax } from '../src/price.mjs';

test('subtotal sums price x qty', () => {
  assert.equal(subtotal([{ price: 100, qty: 2 }, { price: 50, qty: 1 }]), 250);
});

test('tax rounds down, refuses a negative rate', () => {
  assert.equal(tax(999), 99);
  assert.throws(() => tax(100, -1), RangeError);
});

test('shipping is free from 5000', () => {
  assert.equal(shipping(4999), 500);
  assert.equal(shipping(5000), 0);
});
