import { ready, withState } from './helpers.ts';
import { expect, test } from './cov.ts';

test('lists the first page of the catalog', async ({ page }) => {
  await page.goto('/');
  const view = ready(page, 'catalog-view');
  await expect(view.getByTestId('catalog-count')).toHaveText('60 books');
  await expect(view.getByTestId('book-card')).toHaveCount(12);
  await expect(view.getByTestId('page-indicator')).toHaveText('Page 1 of 5');
  await expect(view.getByTestId('page-prev')).toBeDisabled();
});

test('filters by category and sorts by price', async ({ page }) => {
  await page.goto('/');
  await ready(page, 'catalog-view').waitFor();
  await page.getByTestId('category-filter').selectOption('textbook');
  await page.getByTestId('sort-select').selectOption('price-asc');
  const view = ready(page, 'catalog-view');
  await expect(view.getByTestId('catalog-count')).toHaveText('6 books');
  await expect(page).toHaveURL(/category=textbook/);
  const prices = (await view.getByTestId('book-price').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-amount'))))) as number[];
  expect(prices).toHaveLength(6);
  expect(prices).toEqual([...prices].sort((a, b) => a - b));
  await expect(view.getByTestId('book-category').first()).toHaveText('Textbooks');
});

test('pages through the results and keeps the page in the address', async ({ page }) => {
  await page.goto('/');
  await ready(page, 'catalog-view').waitFor();
  const first = await page.getByTestId('book-title').first().textContent();
  await page.getByTestId('page-next').click();
  const view = ready(page, 'catalog-view');
  await expect(view.getByTestId('page-indicator')).toHaveText('Page 2 of 5');
  await expect(page).toHaveURL(/page=2/);
  await expect(view.getByTestId('book-title').first()).not.toHaveText(first ?? '');
  await page.reload();
  await expect(ready(page, 'catalog-view').getByTestId('page-indicator')).toHaveText('Page 2 of 5');
});

// timing-sensitive: the results must follow the typing within 700ms (a 250ms debounce, then the
// API's search); on a loaded machine the page can take longer and the assertion times out.
test('finds books as you type', async ({ page }) => {
  await page.goto('/');
  await ready(page, 'catalog-view').waitFor();
  await page.getByTestId('catalog-search').pressSequentially('river', { delay: 20 });
  await expect(page.getByTestId('catalog-count')).toHaveText('3 books', { timeout: 700 });
  const titles = await page.getByTestId('book-title').allTextContents();
  expect(titles.sort()).toEqual(['The River Algorithm', 'The River Fox', 'The River Promise']);
});

test("shows prices in the region's currency", async ({ page }) => {
  await withState(page, { region: 'GB' });
  await page.goto('/');
  const price = ready(page, 'catalog-view').locator('[data-testid="book-card"][data-sku="bk-001"] [data-testid="book-price"]');
  await expect(price).toHaveAttribute('data-currency', 'GBP');
  await expect(price).toHaveText(/^£\d+\.\d\d$/);
});
