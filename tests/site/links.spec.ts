import { test, expect } from './fixture.ts';

test('directory indexes load directly and all internal links, fragments and assets resolve', async ({ page, baseURL, request }) => {
  const visited = new Set<string>();
  const queue = new Set(['', 'ai/?source=smoke', 'demo/', 'docs/', 'authoring/'].map(p => baseURL + p));
  for (const href of queue) {
    const url = new URL(href);
    const fragment = url.hash;
    url.hash = '';
    if (url.pathname.endsWith('/')) {
      if (visited.has(url.href) && !fragment) continue;
      const response = await page.goto(href);
      expect(response?.status(), href).toBe(200);
      if (fragment) await expect(page.locator(fragment)).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), href).toBe(true);
      if (visited.has(url.href)) continue;
      const links = await page.locator('a[href], link[href], script[src], img[src]').evaluateAll(nodes =>
        nodes.map(node => new URL(node.getAttribute('href') ?? node.getAttribute('src')!, document.baseURI).href));
      for (const target of links) {
        if (new URL(target).origin !== url.origin) continue;
        expect(target.startsWith(baseURL!), target).toBe(true);
        queue.add(target);
      }
      await page.reload();
    } else {
      const response = await request.get(url.href);
      expect(response.status(), url.href).toBe(200);
      expect((await response.body()).length).toBeGreaterThan(0);
    }
    visited.add(url.href);
  }
  for (const file of ['authoring/authoring.zip', 'authoring/README.md', 'authoring/examples/Press.md', 'demo/demo.js', 'today.png']) {
    expect(visited.has(baseURL + file), file).toBe(true);
  }
  expect((await request.get('missing/')).status()).toBe(404);
  expect((await request.get('api/journal')).status()).toBe(404);
});

test('clipboard denied reveals selected prompt for keyboard copying', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.goto('ai/');
  await page.getByRole('button', { name: 'Copy prompt' }).last().press('Enter');
  const selection = page.getByRole('textbox', { name: /Garmin/ });
  await expect(selection).toBeFocused();
  expect(await selection.evaluate((field: HTMLTextAreaElement) => field.selectionEnd)).toBe((await selection.inputValue()).length);
});
