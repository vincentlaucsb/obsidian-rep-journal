import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'gallery.spec.ts',
  outputDir: '../../visual-results',
  snapshotPathTemplate: '{testDir}/../visual-baselines/{projectName}/{arg}{ext}',
  updateSnapshots: 'none',
  reporter: [['list'], ['html', { outputFolder: '../../visual-report', open: 'never' }]],
  workers: 1,
  forbidOnly: true,
  timeout: 90_000,
  expect: { toHaveScreenshot: { animations: 'disabled', caret: 'hide', maxDiffPixels: 0 } },
  use: {
    browserName: 'chromium', locale: 'en-US', timezoneId: 'UTC', deviceScaleFactor: 1,
    reducedMotion: 'reduce', screenshot: 'only-on-failure', trace: 'retain-on-failure',
  },
  projects: (['light', 'dark'] as const).flatMap(colorScheme => [
    { name: 'desktop-' + colorScheme, use: { colorScheme, viewport: { width: 1280, height: 900 } } },
    { name: 'mobile-' + colorScheme, use: { colorScheme, viewport: { width: 390, height: 844 } } },
  ]),
});
