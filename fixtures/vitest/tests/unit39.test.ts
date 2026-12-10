import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit39 heavy part', () => {
  expect(burn(52)).toBeGreaterThan(0);
});

test('unit39 light part', () => {
  expect(burn(22)).toBeGreaterThan(0);
});
