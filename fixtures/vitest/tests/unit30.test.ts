import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit30 heavy part', () => {
  expect(burn(58)).toBeGreaterThan(0);
});

test('unit30 light part', () => {
  expect(burn(25)).toBeGreaterThan(0);
});
