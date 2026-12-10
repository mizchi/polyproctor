import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit06 heavy part', () => {
  expect(burn(88)).toBeGreaterThan(0);
});

test('unit06 light part', () => {
  expect(burn(37)).toBeGreaterThan(0);
});
