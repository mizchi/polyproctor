import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit27 heavy part', () => {
  expect(burn(61)).toBeGreaterThan(0);
});

test('unit27 light part', () => {
  expect(burn(26)).toBeGreaterThan(0);
});
