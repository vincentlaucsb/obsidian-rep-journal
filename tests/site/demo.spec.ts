import { expect, test } from '@playwright/test';

test('offline Today → PR → Progress', async ({ page, context }) => {
  page.on('pageerror', e => console.error(e));
  await page.goto('demo/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Log another set for Bench Press').click({ timeout: 4000 });
  await context.setOffline(true);
  await page.getByLabel('Weight (lb)', { exact: true }).fill('155');
  await page.getByLabel('Reps', { exact: true }).fill('8');
  await button('Log set').click();
  await expect(page.getByText(/155/).first()).toBeVisible();
  await button('Rep Journal, Today').click();
  await button('View progress for Bench Press').click();
  await expect(page.getByLabel('Exercise history')).toContainText('155');
  await expect(page.locator('.page svg').first()).toBeVisible();
});
