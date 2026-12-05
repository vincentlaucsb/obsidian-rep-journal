import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { journalSettingsFile } from '../../src/journal-paths.ts';
import { localDate, parseWorkout } from '../../src/model.ts';
import { exerciseName, test } from './obsidian.ts';

for (const host of ['Obsidian', 'standalone'] as const) {
  test(`${host} includes typing time in the rest timer only after a successful log`, async ({ obsidian: { page, vault } }) => {
    const server = host === 'standalone' ? await startStandalone(vault, 0) : undefined;
    try {
      if (server) await page.goto(server.origin);
      else await page.getByLabel('Open workout log', { exact: true }).click();
      const journal = page.locator('.rep-journal-modern');
      const timer = journal.getByRole('timer');
      const log = journal.getByRole('button', { name: '+ Log set', exact: true });
      const back = journal.getByRole('button', { name: '← Workout log', exact: true });
      const submit = journal.getByRole('button', { name: 'Log set', exact: true });
      const reps = journal.getByLabel('Reps', { exact: true });
      const day = localDate();
      const start = new Date(day + 'T10:00:00').getTime();
      const at = (seconds: number) => page.clock.setFixedTime(new Date(start + seconds * 1000));
      await at(0);
      await log.click();
      await back.click();
      await expect(timer).toBeHidden();
      await at(10);
      await log.click();
      await at(20);
      await journal.getByRole('button', { name: exerciseName, exact: true }).click();
      await journal.getByLabel('Weight (lb)', { exact: true }).fill('100');
      await submit.click();
      await expect(timer).toBeHidden();
      await at(75);
      await reps.fill('5');
      await submit.click();
      await expect(timer).toHaveText('Last set logged 1:05 ago');
      await at(376);
      await expect(timer).toHaveText('Last set logged 6:06 ago');
      await reps.fill('7');
      await at(388);
      await expect(timer).toHaveText('Last set logged 6:18 ago');
      await expect(reps).toHaveValue('7');
      await submit.click();
      await expect(timer).toHaveText('Last set logged 0:12 ago');
      await back.click();
      await expect(timer).toHaveText('Last set logged 0:12 ago');
      const path = join(vault, 'Rep Journal', 'Workouts', day.slice(0, 4), day + '-day.json');
      const saved = parseWorkout(await readFile(path, 'utf8'));
      expect(saved.sets.map(set => set.loggedAt)).toEqual([10, 376].map(s => new Date(start + s * 1000).toISOString()));
      if (server) {
        await journal.getByRole('button', { name: 'Menu', exact: true }).click();
        await journal.getByRole('button', { name: 'Settings', exact: true }).click();
        const toggle = journal.getByRole('checkbox', { name: 'Rest timer' });
        await expect(toggle).toBeChecked();
        await toggle.uncheck();
        await expect(toggle).toBeEnabled();
        await page.reload();
        await expect(log).toBeVisible();
        await expect(timer).toBeHidden();
      } else {
        const settingsButton = page.locator('.clickable-icon:has(.lucide-settings)').filter({ visible: true });
        const [settings] = await Promise.all([page.context().waitForEvent('page'), settingsButton.click()]);
        await settings.getByText('Rep Journal', { exact: true }).click();
        await settings.locator('.setting-item').filter({ has: settings.getByText('Rest timer', { exact: true }) })
          .locator('.checkbox-container').click();
        await expect.poll(async () => JSON.parse(await readFile(join(vault, journalSettingsFile), 'utf8').catch(() => '{}')) as unknown)
          .toMatchObject({ restTimerEnabled: false });
        await settings.close();
        await expect(timer).toBeHidden();
      }
    } finally {
      if (server) await new Promise<void>(resolve => server.server.close(() => resolve()));
    }
  });
}
