import { expect, test } from '@playwright/test';

test('has a title', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Flaky menu');
});

test('waits for the menu button', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Menu' })).toBeVisible({ timeout: 2000 });
});
