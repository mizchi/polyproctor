import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit28 heavy part', () => {
  expect(burn(140)).toBeGreaterThan(0);
});

test('unit28 light part', () => {
  expect(burn(60)).toBeGreaterThan(0);
});
