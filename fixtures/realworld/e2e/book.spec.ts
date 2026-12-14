import { ready } from './helpers.ts';
import { expect, test } from './cov.ts';

test('shows a book and adds copies to the cart', async ({ page }) => {
  await page.goto('/#/book/bk-001');
  const view = ready(page, 'book-view');
  await expect(view.getByTestId('book-detail-title')).toHaveText('The Winter Garden II');
  await expect(view.getByTestId('book-detail-author')).toHaveText('by Jun Moreau');
  await expect(view.getByTestId('book-detail-isbn')).toHaveText('9783728813209');
  await expect(view.getByTestId('book-detail-price')).toHaveText('$16.99');
  await view.getByTestId('add-qty').fill('3');
  await view.getByTestId('add-to-cart').click();
  await expect(view.getByTestId('add-to-cart-status')).toHaveAttribute('data-kind', 'success');
  await expect(page.getByTestId('cart-count')).toHaveText('3');
});

test('a book out of stock cannot be added', async ({ page }) => {
  await page.goto('/#/book/bk-006');
  const view = ready(page, 'book-view');
  await expect(view.getByTestId('stock-badge')).toHaveAttribute('data-stock-level', 'out');
  await expect(view.getByTestId('add-to-cart')).toBeDisabled();
});

test('a book that does not exist', async ({ page }) => {
  await page.goto('/#/book/bk-999');
  await expect(page.getByTestId('book-not-found')).toHaveText('There is no such book.');
});
