import { existsSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
// fails while the marker (PROCTOR_FAIL_ONCE) does not exist, and creates it
test('fails once', async ({ page }) => {
  await page.setContent('<p>tea</p>');
  const m = process.env.PROCTOR_FAIL_ONCE;
  if (m && !existsSync(m)) {
    writeFileSync(m, '');
    expect(1).toBe(2);
  }
  await expect(page.locator('p')).toHaveText('tea');
});
for (const n of [1, 2, 3]) test(`passes ${n}`, async ({ page }) => { await page.setContent(`<p>${n}</p>`); await expect(page.locator('p')).toHaveText(String(n)); });
