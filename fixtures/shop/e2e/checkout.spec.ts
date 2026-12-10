import { expect, test } from './cov.ts';

test('totals two kinds of item with tax and free shipping', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add tea' }).click();
  await page.getByRole('button', { name: 'Add cup' }).click();
  await page.getByRole('button', { name: 'Add cup' }).click();
  await expect(page.locator('#count')).toHaveText('3 items');
  // 6000 + 600 tax, shipping free from 5000
  await expect(page.getByRole('status')).toHaveText('¥6,600');
});
