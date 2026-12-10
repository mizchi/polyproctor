import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit19 heavy part', () => {
  expect(burn(200)).toBeGreaterThan(0);
});

test('unit19 light part', () => {
  expect(burn(86)).toBeGreaterThan(0);
});
