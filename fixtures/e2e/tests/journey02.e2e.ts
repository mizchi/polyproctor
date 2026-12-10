import { test, expect } from 'e2e';
import { burn } from '../burn.ts';

test('journey02 increments the counter', async ({ app, screen }) => {
  await app.open('/');
  await screen.getByRole('button', { name: 'Increment' }).click();
  await expect(screen.getByRole('status')).toContainText('1');
  burn(1061);
});
