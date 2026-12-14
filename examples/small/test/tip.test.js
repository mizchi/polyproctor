import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tipFor, totalWithTip } from '../src/tip.js';

test('a percent of the bill', () => {
  assert.equal(tipFor(10000, 15), 1500);
  assert.equal(tipFor(999, 10), 100); // 99.9 rounds up
});

test('rounded up to a step', () => {
  assert.equal(tipFor(4321, 10, 100), 500);
  assert.equal(totalWithTip(4321, 10, 100), 4821);
});

test('no negative bills', () => {
  assert.throws(() => tipFor(-1, 10));
});
