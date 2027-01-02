import process from 'node:process';
import { test, expect } from './fixture.ts';

if (process.env.UPDATE_SITE_IMAGES) test('capture fictional Today', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-02T19:00:00Z'));
  await page.addInitScript(() => { Math.random = () => 0.42; });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 660, height: 490 });
  await page.goto('demo/');
  await expect(page.getByText('Upper body', { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: 'site/today.png' });
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('./');
  await page.screenshot({ path: 'docs/demo-home.png' });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('demo/');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.getByText('Upper body', { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: 'docs/demo-mobile.png' });
  await page.getByRole('button', { name: 'Try a plan' }).click();
  await page.getByText('Use sample').click();
  await expect(page.locator('#preview')).toContainText('Superset');
  await page.screenshot({ path: 'docs/demo-preview.png' });
});
