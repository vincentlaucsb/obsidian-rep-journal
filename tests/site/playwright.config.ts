import { defineConfig } from '@playwright/test';
const baseURL = 'http://127.0.0.1:4328/obsidian-rep-journal/';
export default defineConfig({
  use: { baseURL }, timeout: 20000, expect: { timeout: 3500 },
  webServer: { command: 'node ../../scripts/site-preview.ts', url: baseURL + 'demo/' },
});

