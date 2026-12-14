import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quote, setDiscount } from '../src/cart.ts';
import { loadMenu } from '../src/menu.ts';

const menu = loadMenu();

test('a quote adds the lines, the discount and the delivery fee', () => {
  const q = quote(menu, [{ sku: 'bento-salmon', qty: 1 }, { sku: 'miso-soup', qty: 1 }], 300);
  assert.deepEqual([q.subtotal, q.discount, q.delivery, q.total], [1130, 100, 300, 1330]);
});

test('a bento and a soup make a set', () => {
  assert.equal(setDiscount(menu, [{ sku: 'bento-tofu', qty: 3 }, { sku: 'miso-soup', qty: 2 }]), 200);
  assert.equal(setDiscount(menu, [{ sku: 'onigiri-ume', qty: 3 }, { sku: 'miso-soup', qty: 2 }]), 0);
});

test('delivery is free from 3000', () => {
  const q = quote(menu, [{ sku: 'bento-salmon', qty: 3 }, { sku: 'miso-soup', qty: 2 }], 300);
  assert.equal(q.total, 3040);
  assert.equal(q.delivery, 0);
});

test('empty carts and bad quantities are refused', () => {
  assert.throws(() => quote(menu, [], 0), /empty/);
  assert.throws(() => quote(menu, [{ sku: 'onigiri-ume', qty: 0 }], 0), /bad quantity/);
});
