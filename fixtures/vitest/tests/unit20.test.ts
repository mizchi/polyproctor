import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit20 heavy part', () => {
  expect(burn(41)).toBeGreaterThan(0);
});

test('unit20 light part', () => {
  expect(burn(18)).toBeGreaterThan(0);
});
