import { BOB, login, ready, seedCart, withState } from './helpers.ts';
import { expect, test } from './cov.ts';

test('checkout asks to log in first, then comes back to the cart', async ({ page, request }) => {
  await withState(page, { cartId: await seedCart(request, [['bk-002', 1]]) });
  await page.goto('/#/cart');
  await ready(page, 'cart-view').waitFor();
  await expect(page.getByTestId('checkout-button')).toBeDisabled();
  await page.getByTestId('checkout-login-link').click();
  await page.getByTestId('login-email').fill(BOB.email);
  await page.getByTestId('login-password').fill(BOB.password);
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/#\/cart$/);
  await expect(page.getByTestId('user-name')).toContainText(BOB.name);
  await expect(page.getByTestId('checkout-button')).toBeEnabled();
});

test('a wrong password is turned down', async ({ page }) => {
  await page.goto('/#/login');
  await page.getByTestId('login-email').fill(BOB.email);
  await page.getByTestId('login-password').fill('not-his-password');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('login-error')).toBeVisible();
  await expect(page.getByTestId('nav-login')).toBeVisible();
});

test('places an order, finds it in the export, and cancels it', async ({ page, request }) => {
  const session = await login(request, BOB);
  await withState(page, { cartId: await seedCart(request, [['bk-002', 1], ['bk-040', 2]]), region: 'US-NY', session });
  await page.goto('/#/checkout');
  const view = ready(page, 'checkout-view');
  await expect(view.getByTestId('checkout-line')).toHaveCount(2);
  await expect(view.getByTestId('checkout-region')).toHaveAttribute('data-region', 'US-NY');
  await view.getByTestId('place-order').click();

  const id = (await page.getByTestId('order-confirmation-id').textContent()) ?? '';
  expect(id).toMatch(/^ord_\d{6}$/);
  await expect(page.getByTestId('cart-count')).toHaveText('0');
  const row = ready(page, 'orders-view').locator(`[data-testid="order-row"][data-order-id="${id}"]`);
  await expect(row).toHaveAttribute('data-status', 'placed');

  // the export the analytics read has it, in the contract's shape
  const lines = (await (await request.get('/api/export/orders.jsonl')).text()).trim().split('\n').map((l) => JSON.parse(l));
  const exported = lines.find((o) => o.orderId === id);
  expect(exported).toMatchObject({ customerId: session.customer.id, region: 'US-NY', currency: 'USD', status: 'placed' });
  expect(exported.items.map((i: { sku: string }) => i.sku).sort()).toEqual(['bk-002', 'bk-040']);

  await row.getByTestId('order-cancel').click();
  await expect(page.locator(`[data-testid="order-row"][data-order-id="${id}"]`)).toHaveAttribute('data-status', 'cancelled');
});
