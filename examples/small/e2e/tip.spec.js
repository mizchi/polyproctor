import { expect, test } from './cov.js';

test('the tip follows the bill and the percent', async ({ page }) => {
  await page.goto('/web/');
  await page.getByLabel('Bill').fill('40.00');
  await page.getByLabel('Tip %').fill('10');
  await expect(page.getByTestId('tip')).toHaveText('4.00');
  await expect(page.getByTestId('total')).toHaveText('44.00');
});

test('rounding the tip up', async ({ page }) => {
  await page.goto('/web/');
  await page.getByLabel('Bill').fill('43.21');
  await page.getByLabel('Tip %').fill('10');
  await page.getByLabel('round the tip up').check();
  await expect(page.getByTestId('tip')).toHaveText('5.00');
});
