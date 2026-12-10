import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit29 heavy part', () => {
  expect(burn(38)).toBeGreaterThan(0);
});

test('unit29 light part', () => {
  expect(burn(16)).toBeGreaterThan(0);
});
