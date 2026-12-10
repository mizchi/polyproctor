import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit34 heavy part', () => {
  expect(burn(117)).toBeGreaterThan(0);
});

test('unit34 light part', () => {
  expect(burn(50)).toBeGreaterThan(0);
});
