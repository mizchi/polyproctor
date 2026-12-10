import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plural, yen } from '../src/format.mjs';

test('yen groups thousands and keeps the sign', () => {
  assert.equal(yen(1234567), '¥1,234,567');
  assert.equal(yen(-500), '-¥500');
});

test('plural', () => {
  assert.equal(plural(1, 'item'), '1 item');
  assert.equal(plural(3, 'item'), '3 items');
});
