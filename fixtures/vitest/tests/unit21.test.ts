import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit21 heavy part', () => {
  expect(burn(67)).toBeGreaterThan(0);
});

test('unit21 light part', () => {
  expect(burn(28)).toBeGreaterThan(0);
});
