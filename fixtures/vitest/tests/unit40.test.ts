import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit40 heavy part', () => {
  expect(burn(100)).toBeGreaterThan(0);
});

test('unit40 light part', () => {
  expect(burn(43)).toBeGreaterThan(0);
});
