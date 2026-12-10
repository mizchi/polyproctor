import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit16 heavy part', () => {
  expect(burn(233)).toBeGreaterThan(0);
});

test('unit16 light part', () => {
  expect(burn(100)).toBeGreaterThan(0);
});
