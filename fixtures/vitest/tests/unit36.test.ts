import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit36 heavy part', () => {
  expect(burn(54)).toBeGreaterThan(0);
});

test('unit36 light part', () => {
  expect(burn(23)).toBeGreaterThan(0);
});
