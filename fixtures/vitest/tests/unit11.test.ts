import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit11 heavy part', () => {
  expect(burn(46)).toBeGreaterThan(0);
});

test('unit11 light part', () => {
  expect(burn(19)).toBeGreaterThan(0);
});
