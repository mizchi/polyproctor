import { expect, test } from './cov.js';

test('the menu leaves out what an allergy rules out', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('menu')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('[data-sku]')).toHaveCount(5);
  await page.getByLabel('no soy').check();
  await expect(page.locator('[data-sku]')).toHaveCount(3);
  await expect(page.locator('[data-sku="miso-soup"]')).toHaveCount(0);
});
