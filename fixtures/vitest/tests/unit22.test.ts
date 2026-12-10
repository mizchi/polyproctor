import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit22 heavy part', () => {
  expect(burn(175)).toBeGreaterThan(0);
});

test('unit22 light part', () => {
  expect(burn(75)).toBeGreaterThan(0);
});
