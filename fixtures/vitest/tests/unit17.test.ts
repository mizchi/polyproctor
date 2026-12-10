import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit17 heavy part', () => {
  expect(burn(43)).toBeGreaterThan(0);
});

test('unit17 light part', () => {
  expect(burn(18)).toBeGreaterThan(0);
});
