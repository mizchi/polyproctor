import { expect, test } from './cov.ts';

test('a coupon lowers the total', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add cup' }).click();
  await page.getByLabel('Coupon').fill('SAVE10');
  await page.getByRole('button', { name: 'Apply' }).click();
  // 2400 + 240 + 500 = 3140, less 10%
  await expect(page.getByRole('status')).toHaveText('¥2,826');
});

test('an unknown coupon is refused', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add tea' }).click();
  await page.getByLabel('Coupon').fill('BOGUS');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('alert')).toHaveText('unknown code');
});
