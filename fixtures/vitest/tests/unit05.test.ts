import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit05 heavy part', () => {
  expect(burn(48)).toBeGreaterThan(0);
});

test('unit05 light part', () => {
  expect(burn(21)).toBeGreaterThan(0);
});
