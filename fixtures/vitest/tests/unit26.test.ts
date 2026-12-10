import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit26 heavy part', () => {
  expect(burn(39)).toBeGreaterThan(0);
});

test('unit26 light part', () => {
  expect(burn(17)).toBeGreaterThan(0);
});
