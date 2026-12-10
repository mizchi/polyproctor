import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit09 heavy part', () => {
  expect(burn(83)).toBeGreaterThan(0);
});

test('unit09 light part', () => {
  expect(burn(35)).toBeGreaterThan(0);
});
