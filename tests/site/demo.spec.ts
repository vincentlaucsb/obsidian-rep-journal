import { expect, test } from './fixture.ts';

test('offline Today → PR → Progress', async ({ page, context }) => {
  await page.goto('./');
  await page.getByRole('link', { name: /Try the demo/ }).click();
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
  await expect(page.locator('.strength-chart-detail')).toContainText('155');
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

test('metric logging, rest, editing, deleting, theme and Calendar', async ({ page }) => {
  await page.goto('demo/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Options').click();
  await page.getByLabel('Theme').selectOption('dark');
  await button('Close').click();
  await page.reload();
  await expect(page.locator('body')).toHaveCSS('color-scheme', 'dark');
  await button('Menu').click();
  await button('Settings').click();
  await page.getByLabel('Measurement system').selectOption('metric');
  await expect(page.getByLabel('Measurement system')).toBeEnabled();
  await button('Rep Journal, Today').click();
  await button('Log another set for Bench Press').click();
  await button('Use last set').click();
  const weight = page.getByLabel('Weight (kg)', { exact: true });
  expect(Number(await weight.inputValue())).toBeCloseTo(61.23, 0);
  await weight.fill('65.125');
  await button('Log set').click();
  await expect(page.locator('.record-toast')).toContainText('8-rep PR');
  await button('Rep Journal, Today').click();
  await expect(page.getByRole('timer')).toBeVisible();
  await button('Edit set 2 for Bench Press').click();
  await expect(weight).toHaveValue('65.125');
  await weight.fill('67.5');
  await button('Save set').click();
  await expect(page.locator('.exercise-card')).toContainText('67.5');
  await button('Edit set 2 for Bench Press').click();
  await button('Delete set').click();
  await button('Confirm delete').click();
  await expect(button('Edit set 2 for Bench Press')).toHaveCount(0);
  await button('Calendar').click();
  await expect(page.getByLabel('Workout dates')).toBeVisible();
});

test('a full store leaves the entry editable for retry', async ({ page }) => {
  await page.goto('demo/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Log another set for Bench Press').click();
  await button('Use last set').click();
  await page.evaluate(() => {
    const original = Object.getOwnPropertyDescriptor(Storage.prototype, 'setItem')!;
    Storage.prototype.setItem = function () { Object.defineProperty(Storage.prototype, 'setItem', original); throw new Error('full'); };
  });
  await button('Log set').click();
  await expect(page.getByText(/Free browser storage/)).toBeVisible();
  await expect(page.getByLabel('Reps', { exact: true })).toHaveValue('8');
  await button('Log set').click();
  await expect(page.getByLabel('Reps', { exact: true })).toHaveValue('');
  await button('Rep Journal, Today').click();
  await expect(page.locator('.set-row')).toHaveCount(2);
});

test('edit exercise metadata, advance split and see weekly cardio offline', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2027-01-02T19:00:00Z'));
  await page.goto('demo/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Skip').click();
  await expect(page.getByLabel('Training split')).toContainText('Lower body');
  await button('Exercises').click();
  await button('New exercise').click();
  await page.getByLabel('Display name').fill('Développé, "pause"');
  await button('Save exercise').click();
  await button('Développé, "pause"').click();
  await page.getByLabel('Display name').fill('Paused press');
  await button('Save exercise').click();
  await expect(page.getByRole('button', { name: /Paused press/ })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Training split')).toContainText('Lower body');
  await context.setOffline(true);
  await button('Weekly summary').click();
  await expect(page.locator('path.pie-slice').first()).toBeVisible();
});

test('a new date keeps the previous journal and starts an empty Today', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-31T19:00:00Z'));
  await page.goto('demo/');
  await expect(page.getByText('Bench Press', { exact: true })).toBeVisible();
  await page.clock.setFixedTime(new Date('2027-01-01T19:00:00Z'));
  await page.reload();
  await expect(page.getByText('No sets logged for this day.')).toBeVisible();
  await page.getByRole('button', { name: 'Previous workout day' }).click();
  await expect(page.getByText('Bench Press', { exact: true })).toBeVisible();
});
