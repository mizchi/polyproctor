import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit02 heavy part', () => {
  expect(burn(50)).toBeGreaterThan(0);
});

test('unit02 light part', () => {
  expect(burn(21)).toBeGreaterThan(0);
});
