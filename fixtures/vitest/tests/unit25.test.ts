import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit25 heavy part', () => {
  expect(burn(155)).toBeGreaterThan(0);
});

test('unit25 light part', () => {
  expect(burn(67)).toBeGreaterThan(0);
});
