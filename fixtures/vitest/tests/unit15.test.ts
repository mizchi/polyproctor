import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit15 heavy part', () => {
  expect(burn(74)).toBeGreaterThan(0);
});

test('unit15 light part', () => {
  expect(burn(31)).toBeGreaterThan(0);
});
