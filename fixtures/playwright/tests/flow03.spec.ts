import { test, expect } from '@playwright/test';
import { burn } from '../burn.js';

test('flow03 increments the counter', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Increment' }).click();
  await expect(page.getByRole('status')).toHaveText('1');
  burn(1159);
});
