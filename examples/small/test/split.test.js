import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, splitByWeight } from '../src/split.js';

const sum = (xs) => xs.reduce((a, x) => a + x, 0);

test('even shares add up to the total', () => {
  assert.deepEqual(split(1000, 4), [250, 250, 250, 250]);
  assert.deepEqual(split(1000, 3), [334, 333, 333]);
});

test('shares by weight add up to the total', () => {
  const shares = splitByWeight(1001, [2, 1, 1]);
  assert.equal(sum(shares), 1001);
  assert.deepEqual(shares, [501, 250, 250]);
});

test('every split of many totals adds up', () => {
  for (let total = 0; total < 2000; total += 7) for (const people of [1, 2, 3, 6, 7]) assert.equal(sum(split(total, people)), total);
});
