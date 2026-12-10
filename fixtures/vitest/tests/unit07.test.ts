import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit07 heavy part', () => {
  expect(burn(467)).toBeGreaterThan(0);
});

test('unit07 light part', () => {
  expect(burn(200)).toBeGreaterThan(0);
});
