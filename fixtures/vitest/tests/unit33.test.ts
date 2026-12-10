import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit33 heavy part', () => {
  expect(burn(56)).toBeGreaterThan(0);
});

test('unit33 light part', () => {
  expect(burn(24)).toBeGreaterThan(0);
});
