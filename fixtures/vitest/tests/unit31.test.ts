import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit31 heavy part', () => {
  expect(burn(127)).toBeGreaterThan(0);
});

test('unit31 light part', () => {
  expect(burn(55)).toBeGreaterThan(0);
});
