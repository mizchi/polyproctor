import { expect, test } from './cov.js';

async function order(page, lines, postcode = '150-0001') {
  await page.goto('/');
  await expect(page.getByTestId('menu')).toHaveAttribute('data-state', 'ready');
  for (const [name, qty] of lines) await page.getByLabel(`${name} quantity`).fill(String(qty));
  await page.getByLabel('Postcode').fill(postcode);
  await page.getByTestId('quote').click();
}

test('a set with delivery nearby', async ({ page }) => {
  await order(page, [['Salmon bento', 1], ['Miso soup', 1]]);
  await expect(page.getByTestId('discount')).toHaveText('¥100');
  await expect(page.getByTestId('delivery')).toHaveText(/¥[34]00/); // ¥400 at lunch rush
});

test('free delivery from ¥3,000', async ({ page }) => {
  await order(page, [['Salmon bento', 3], ['Miso soup', 2]], '160-0022');
  await expect(page.getByTestId('delivery')).toHaveText('¥0');
  await expect(page.getByTestId('total')).toHaveText('¥3,040');
});

test('outside the area, the delivery service says so', async ({ page }) => {
  await order(page, [['Ume onigiri', 2]], '530-0001');
  await expect(page.getByRole('alert')).toHaveText(/outside the delivery area/);
});
