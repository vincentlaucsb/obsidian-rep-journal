import process from 'node:process';
import { test, expect } from '@playwright/test';

test('capture fictional Today', async ({ page }) => {
  test.skip(!process.env.UPDATE_SITE_IMAGES);
  await page.clock.setFixedTime(new Date(2027, 0, 2, 12));
  await page.addInitScript(() => { Math.random = () => 0.42; });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 660, height: 490 });
  await page.goto('demo/');
  await expect(page.getByText('Upper body', { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: 'site/today.png' });
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('./');
  await page.screenshot({ path: 'test-results/home.png' });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('demo/');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: 'test-results/mobile.png' });
});
