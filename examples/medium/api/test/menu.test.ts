import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemOf, loadMenu, safeFor } from '../src/menu.ts';

const menu = loadMenu();

test('the menu has prices in yen', () => {
  assert.equal(menu.currency, 'JPY');
  for (const i of menu.items) assert.ok(Number.isInteger(i.price) && i.price > 0, i.sku);
});

test('items safe for an allergy leave out what has it', () => {
  const skus = safeFor(menu, ['soy']).map((i) => i.sku);
  assert.ok(!skus.includes('bento-tofu') && !skus.includes('miso-soup'));
  assert.ok(skus.includes('bento-salmon'));
});

test('an unknown sku is an error', () => {
  assert.throws(() => itemOf(menu, 'pizza'), /no such item/);
});
