import { expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { localDate } from '../../src/model.ts';
import { exerciseName, test } from './obsidian.ts';

for (const host of ['desktop', 'mobile adapter', 'standalone']) {
  test.describe(host, () => {
    test.use({ androidStorage: host === 'mobile adapter' });
    test('file history restores and reverses an edit after reload', async ({ obsidian: { page, vault } }, info) => {
      const folder = join(vault, 'Rep Journal', 'Workouts');
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'format.rj'), '{"version":1,"months":[]}');
      const standalone = host === 'standalone' ? await startStandalone(vault, 0) : undefined;
      const open = () => page.getByLabel('Open workout log', { exact: true }).click();
      try {
        if (standalone) await page.goto(standalone.origin);
        else await open();
        const journal = page.locator(standalone ? '#journal' : '.rep-journal-modern');
        const button = (name: string) => journal.getByRole('button', { name, exact: true });
        const weight = journal.getByLabel('Weight (lb)', { exact: true });
        await button('+ Log set').click();
        await button(exerciseName).click();
        await weight.fill('185');
        await journal.getByLabel('Reps', { exact: true }).fill('5');
        await button('Log set').click();
        const path = join(folder, localDate().slice(0, 7) + '.csv');
        const text = () => readFile(path, 'utf8').catch(() => '');
        await expect.poll(text).toContain(',185,lb,');
        const original = await text();
        await button('← Workout log').click();
        await button('Edit set 1 for ' + exerciseName).click();
        await weight.fill('1850');
        await button('Save set').click();
        await expect.poll(text).toContain(',1850,lb,');
        const edited = await text();
        await expect(button('Edit set 1 for ' + exerciseName)).toBeVisible();
        await page.reload();
        if (!standalone) await open();
        if (standalone) await page.setViewportSize({ width: 390, height: 844 });
        await button('Menu').click();
        const start = await page.evaluate(() => performance.now());
        await button('File history').click();
        const dialog = page.getByRole('dialog', { name: 'File history' });
        const select = dialog.getByLabel('Revision', { exact: true });
        await expect(select).toBeEnabled();
        await expect(dialog.locator('section')).toContainText(/1,?850 lb/);
        await info.attach('time to populated history', {
          body: String(Math.round(await page.evaluate(() => performance.now()) - start)) + ' ms', contentType: 'text/plain',
        });
        await expect(dialog.getByRole('status')).toContainText('Current version');
        await select.selectOption('1');
        await expect(dialog.locator('section')).toContainText('185 lb');
        expect(await text()).toBe(edited);
        await page.screenshot({ path: info.outputPath('history.png') });
        page.on('dialog', d => { void d.accept(); });
        await button('Restore revision').click();
        await expect.poll(text).toBe(original);
        await expect(select).toBeEnabled();
        await select.selectOption('2');
        await expect(dialog.locator('section')).toContainText(/1,?850 lb/);
        await button('Restore revision').click();
        await expect.poll(text).toBe(edited);
      } finally { standalone?.server.close(); }
    });
  });
}
