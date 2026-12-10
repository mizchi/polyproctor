import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit35 heavy part', () => {
  expect(burn(36)).toBeGreaterThan(0);
});

test('unit35 light part', () => {
  expect(burn(15)).toBeGreaterThan(0);
});
