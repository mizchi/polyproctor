import { expect, test } from '@playwright/test';

// The button comes 0-600ms after load and the click waits 450ms for it: fails 25% of the time.
test('opens the menu', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Menu' }).click({ timeout: 450 });
  await expect(page.getByText('Sencha')).toBeVisible();
});

test('shows the opening hours', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#hours')).toHaveText('Open 9-18');
});
