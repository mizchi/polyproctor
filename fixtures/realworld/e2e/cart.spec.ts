// The cart's quote comes from the whole stack: the API asks the Rust pricing CLI for the prices and
// the Go shipping service for the options.
import { amount, priced, ready, seedCart, withState } from './helpers.ts';
import { expect, test } from './cov.ts';

test('prices the cart with tax and shipping', async ({ page, request }) => {
  await withState(page, { cartId: await seedCart(request, [['bk-001', 2]]), region: 'US-CA' });
  await page.goto('/#/cart');
  await expect(ready(page, 'cart-view').getByTestId('cart-line')).toHaveCount(1);
  await expect(amount(page, 'quote-subtotal')).toHaveAttribute('data-amount', '3398');
  // US-CA 7.25% of 33.98, half to even
  await expect(amount(page, 'quote-tax')).toHaveAttribute('data-amount', '246');
  await expect(amount(page, 'quote-shipping')).toHaveAttribute('data-amount', '599');
  await expect(amount(page, 'quote-total')).toHaveText('$42.43');
  await expect(page.getByTestId('shipping-estimated')).toHaveCount(0);
});

test('applies a coupon and turns down one it does not know', async ({ page, request }) => {
  await withState(page, { cartId: await seedCart(request, [['bk-001', 2]]), region: 'US-CA' });
  await page.goto('/#/cart');
  await priced(page).waitFor();
  for (const code of ['SAVE10', 'BOGUS']) {
    await page.getByTestId('coupon-input').fill(code);
    await page.getByTestId('coupon-apply').click();
    await expect(page.locator(`[data-testid="coupon-chip"][data-code="${code}"]`)).toBeVisible();
  }
  await expect(priced(page).getByTestId('applied-coupon')).toHaveAttribute('data-code', 'SAVE10');
  await expect(priced(page).locator('[data-testid="rejected-coupon"][data-code="BOGUS"]')).toHaveAttribute('data-reason', 'unknown');
  await expect(amount(page, 'quote-discount')).toHaveAttribute('data-amount', '340');
  await expect(amount(page, 'quote-total')).toHaveAttribute('data-amount', '3879');
});

test('express shipping costs more and arrives sooner', async ({ page, request }) => {
  await withState(page, { cartId: await seedCart(request, [['bk-001', 2]]), region: 'US-CA' });
  await page.goto('/#/cart');
  await priced(page).waitFor();
  const eta = async (service: string) => (await page.locator(`[data-testid="shipping-option"][data-service="${service}"] [data-testid="shipping-eta"]`).getAttribute('data-eta')) ?? '';
  const [standard, express] = [await eta('standard'), await eta('express')];
  expect(express < standard).toBe(true);
  await page.getByTestId('shipping-option-express').check();
  await expect(amount(page, 'quote-shipping')).toHaveAttribute('data-amount', '1499');
  await expect(amount(page, 'quote-total')).toHaveAttribute('data-amount', '5143');
});

test('in Japan the cart is in yen', async ({ page, request }) => {
  await withState(page, { cartId: await seedCart(request, [['bk-001', 2]]) });
  await page.goto('/#/cart');
  await priced(page).waitFor();
  await page.getByTestId('region-select').selectOption('JP');
  await expect(amount(page, 'quote-total')).toHaveAttribute('data-currency', 'JPY');
  await expect(amount(page, 'quote-total')).toHaveText('¥7,610');
});

test('a quantity changed, then the line removed', async ({ page, request }) => {
  await withState(page, { cartId: await seedCart(request, [['bk-001', 2], ['bk-013', 1]]) });
  await page.goto('/#/cart');
  await expect(ready(page, 'cart-view').getByTestId('cart-line')).toHaveCount(2);
  await expect(page.getByTestId('cart-count')).toHaveText('3');
  const line = page.locator('[data-testid="cart-line"][data-sku="bk-001"]');
  await line.getByTestId('cart-line-qty').fill('1');
  await line.getByTestId('cart-line-qty').dispatchEvent('change');
  await expect(amount(page, 'quote-subtotal')).toHaveAttribute('data-amount', String(1699 + 699));
  await line.getByTestId('cart-line-remove').click();
  await page.locator('[data-testid="cart-line"][data-sku="bk-013"]').getByTestId('cart-line-remove').click();
  await expect(page.getByTestId('cart-empty')).toBeVisible();
  await expect(page.getByTestId('cart-count')).toHaveText('0');
  await expect(page.getByTestId('checkout-button')).toBeDisabled();
});
