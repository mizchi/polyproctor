import { expect, test } from './cov.ts';

test('shows an empty cart', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#items')).toHaveText('Your cart is empty');
});

test('removes an item', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add tea' }).click();
  await expect(page.locator('#count')).toHaveText('1 item');
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('#items')).toHaveText('Your cart is empty');
});
