import { expect } from '@playwright/test';
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { localDate } from '../../src/model.ts';
import { parseWorkoutCsv } from '../../src/workout-csv.ts';
import { exerciseName, test } from './obsidian.ts';

for (const androidStorage of [false, true]) {
  test.describe(androidStorage ? 'mobile adapter' : 'desktop adapter', () => {
    test.use({ androidStorage });
    test('bundled CSV runs offline and reloads a timestamp-preserving edit @offline-chart', async ({ obsidian: { page, vault } }) => {
      const folder = join(vault, 'Rep Journal', 'Workouts');
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'format.rj'), '{"version":1,"months":[]}');
      const requests: string[] = [];
      await page.route(/^https?:/, route => {
        requests.push(route.request().url());
        return route.abort();
      });
      await page.getByLabel('Open workout log', { exact: true }).click();
      const journal = page.locator('.rep-journal-modern');
      const button = (name: string) => journal.getByRole('button', { name, exact: true });
      await button('+ Log set').click();
      await button(exerciseName).click();
      await journal.getByLabel('Weight (lb)', { exact: true }).fill('135');
      await journal.getByLabel('Reps', { exact: true }).fill('5');
      await button('Log set').click();
      const path = join(folder, localDate().slice(0, 7) + '.csv');
      await expect.poll(() => readFile(path, 'utf8').catch(() => '')).toContain(',135,lb,');
      await journal.getByLabel('Weight (lb)', { exact: true }).fill('140');
      await journal.getByLabel('Reps', { exact: true }).fill('3');
      await button('Log set').click();
      await expect.poll(() => readFile(path, 'utf8')).toContain(',140,lb,');
      await button('← Workout log').click();
      const before = await readFile(path, 'utf8');
      const saved = await parseWorkoutCsv(before);
      expect(saved[0].workout.sets[0].reps).toBe(5);
      const stamp = await stat(path);
      await writeFile(path, before.replace(',135,lb,', ',148,lb,'));
      await utimes(path, stamp.atime, stamp.mtime);
      if (!androidStorage) {
        const report: unknown = JSON.parse(await page.evaluate(() =>
          window.handleCli(['rep-journal:progress', 'exercise=Fixture Bench Press', 'format=json'])));
        expect(report).toMatchObject({ issues: [], sessions: [{ sets: [{ load: { value: 148 } }, { load: { value: 140 } }] }] });
      }
      await page.reload();
      await page.getByLabel('Open workout log', { exact: true }).click();
      await expect(journal.getByText(/148 lb/).first()).toBeVisible();
      expect(requests).toEqual([]);
    });
  });
}

test('standalone Progress invalidates a cached report on external CSV change', async ({ obsidian: { page, vault } }) => {
  const folder = join(vault, 'Rep Journal', 'Workouts');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'format.rj'), '{"version":1,"months":[]}');
  const { server, origin } = await startStandalone(vault, 0);
  try {
    await page.goto(origin);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('+ Log set').click();
    await button(exerciseName).click();
    await page.getByLabel('Weight (lb)', { exact: true }).fill('113');
    await page.getByLabel('Reps', { exact: true }).fill('3');
    await button('Log set').click();
    const path = join(folder, localDate().slice(0, 7) + '.csv');
    await expect.poll(() => readFile(path, 'utf8').catch(() => '')).toContain(',113,lb,');
    await button('← Workout log').click();
    await button('View progress for ' + exerciseName).click();
    const row = page.locator('.progress-session li').first();
    await expect(row).toContainText('113 lb');
    await writeFile(path, (await readFile(path, 'utf8')).replace(',113,lb,', ',128,lb,'));
    await expect(row).toContainText('128 lb');
  } finally {
    server.close();
  }
});
