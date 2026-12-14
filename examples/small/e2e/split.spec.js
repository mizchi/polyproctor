import { expect, test } from './cov.js';

test('shares of the total, one per person', async ({ page }) => {
  await page.goto('/web/');
  await page.getByLabel('Bill').fill('100.00');
  await page.getByLabel('Tip %').fill('0');
  await page.getByLabel('People').fill('3');
  await expect(page.getByTestId('shares').getByRole('listitem')).toHaveText(['33.34', '33.33', '33.33']);
});

test('a bill that is not an amount says so', async ({ page }) => {
  await page.goto('/web/');
  await page.getByLabel('Bill').fill('12.345');
  await expect(page.getByRole('alert')).toHaveText('too many decimals: 12.345');
});
