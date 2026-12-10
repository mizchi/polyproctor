import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit12 heavy part', () => {
  expect(burn(78)).toBeGreaterThan(0);
});

test('unit12 light part', () => {
  expect(burn(33)).toBeGreaterThan(0);
});
