import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit13 heavy part', () => {
  expect(burn(280)).toBeGreaterThan(0);
});

test('unit13 light part', () => {
  expect(burn(120)).toBeGreaterThan(0);
});
