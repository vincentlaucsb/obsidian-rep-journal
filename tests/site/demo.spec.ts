import { expect, test } from '@playwright/test';

test('offline Today → PR → Progress', async ({ page, context }) => {
  page.on('pageerror', e => console.error(e));
  await page.goto('demo/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Log another set for Bench Press').click({ timeout: 4000 });
  await context.setOffline(true);
  await button('Use last set').click();
  await expect(page.getByLabel('Weight (lb)', { exact: true })).toHaveValue('135');
  await page.getByLabel('Weight (lb)', { exact: true }).fill('155');
  await expect(page.getByLabel('Reps', { exact: true })).toHaveValue('8');
  await button('Log set').click();
  await expect(page.locator('.record-toast')).toContainText('New 8-rep PR');
  await button('Rep Journal, Today').click();
  await button('View progress for Bench Press').click();
  await expect(page.getByLabel('Exercise history')).toContainText('155');
  await expect(page.locator('.strength-chart-plot svg').first()).toBeVisible();
});

test('reload, confirmed reset and storage isolation', async ({ page }) => {
  await page.goto('demo/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.evaluate(() => window.localStorage.setItem('another-site', 'keep'));
  await button('Log another set for Bench Press').click();
  await button('Use last set').click();
  await button('Log set').click();
  await expect(page.locator('.session-reference').first()).toContainText('135');
  await button('Rep Journal, Today').click();
  await expect(button('Edit set 2 for Bench Press')).toBeVisible();
  await page.reload();
  await expect(button('Edit set 2 for Bench Press')).toBeVisible();
  await button('Options').click();
  await button('Reset demo').click();
  await Promise.all([page.waitForEvent('load'), button('Replace demo data').click()]);
  await expect(button('Edit set 1 for Bench Press')).toBeVisible();
  await expect(button('Edit set 2 for Bench Press')).toHaveCount(0);
  expect(await page.evaluate(() => window.localStorage.getItem('another-site'))).toBe('keep');
});

test('blocked storage needs explicit opt-in', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }));
  await page.goto('demo/');
  await page.getByText('Start session only').click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
});
