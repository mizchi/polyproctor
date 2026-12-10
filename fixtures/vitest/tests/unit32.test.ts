import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit32 heavy part', () => {
  expect(burn(37)).toBeGreaterThan(0);
});

test('unit32 light part', () => {
  expect(burn(16)).toBeGreaterThan(0);
});
