import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit23 heavy part', () => {
  expect(burn(40)).toBeGreaterThan(0);
});

test('unit23 light part', () => {
  expect(burn(17)).toBeGreaterThan(0);
});
