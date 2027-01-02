import { defineConfig } from '@playwright/test';
import { base } from '../../scripts/site-paths.ts';
const baseURL = 'http://127.0.0.1:4328' + base;
export default defineConfig({
  use: { baseURL, locale: 'en-US', timezoneId: 'America/Phoenix' },
  outputDir: '../../test-results/site', forbidOnly: true, workers: 2, timeout: 30000,
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 900 }, colorScheme: 'light' } },
    { name: 'mobile', use: { viewport: { width: 360, height: 800 }, colorScheme: 'dark', isMobile: true, hasTouch: true } },
  ],
  webServer: { command: 'node ../../scripts/site-preview.ts', url: baseURL + 'demo/' },
});
