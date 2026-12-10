import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit04 heavy part', () => {
  expect(burn(700)).toBeGreaterThan(0);
});

test('unit04 light part', () => {
  expect(burn(300)).toBeGreaterThan(0);
});
