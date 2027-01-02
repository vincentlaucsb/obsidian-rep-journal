import { expect, test as base } from '@playwright/test';

export { expect };
export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('response', response => { if (response.status() >= 400) errors.push(response.url()); });
    await page.route('**/*', async route => {
      const url = route.request().url();
      if (url.startsWith(baseURL!) && !url.includes('/api/')) return route.continue();
      errors.push(url);
      await route.abort();
    });
    await use(page);
    expect(errors).toEqual([]);
  },
});
