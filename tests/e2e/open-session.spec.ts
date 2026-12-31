import { expect, type Page } from '@playwright/test';
import { readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toCsv } from '../../src/exports.ts';
import { readImportVault } from '../../scripts/import-vault.ts';
import { changeWorkout, createWorkout, localDate, makeId } from '../../src/model.ts';
import { serializeWorkoutCsv } from '../../src/workout-csv.ts';
import { exerciseId, exerciseName, test } from './obsidian.ts';
import { readSession } from './workout-files.ts';

for (const androidStorage of [false, true]) {
  test.describe(androidStorage ? 'Android storage' : 'Desktop storage', () => {
    test.use({ androidStorage });
    test('acknowledges the first and tenth set on an empty day while history is blocked', async ({ obsidian }) => {
      await checkDailyLogging(obsidian, androidStorage);
    });
  });
}

async function checkDailyLogging({ page, vault }: { page: Page; vault: string }, androidStorage: boolean) {
  const folder = 'Rep Journal/Workouts';
  const historicalPath = folder + '/2001-01.csv';
  const day = localDate();
  const workout = (date: string, value: number) => changeWorkout(createWorkout(date), { kind: 'add', set: {
    id: makeId(), exerciseId, exerciseName, reps: 5, load: { mode: 'weight', unit: 'lb', value }, warmup: false,
  } });
  const old = await serializeWorkoutCsv([{ path: '2001/2001-01-01.json', workout: workout('2001-01-01', 65) }]);
  await page.evaluate(async ({ folder, historicalPath, old, androidStorage }) => {
    const vault = window.app.vault;
    await vault.createFolder(folder);
    await vault.create(historicalPath, old);
    await vault.create(folder + '/format.rj', '{"version":1,"months":["2001-01"]}');
    const hold = () => {
      document.body.dataset.blockedHistory = document.body.dataset.holdHistory;
      return new Promise<void>((resolve) => window.addEventListener('release-history', () => resolve(), { once: true }));
    };
    if (androidStorage) {
      const read = vault.adapter.readBinary.bind(vault.adapter);
      vault.adapter.readBinary = async (path) => {
        if (path === historicalPath && document.body.dataset.holdHistory) await hold();
        return read(path);
      };
    } else {
      const fs = window.process.getBuiltinModule('node:fs/promises');
      fs.lstat = new Proxy(fs.lstat, {
        apply(lstat, receiver: unknown, args: Parameters<typeof fs.lstat>) {
          if (String(args[0]).split('\\').join('/').endsWith('/' + historicalPath) && document.body.dataset.holdHistory) {
            return hold().then(() => lstat.apply(receiver, args));
          }
          return lstat.apply(receiver, args);
        },
      });
    }
    document.body.dataset.holdHistory = 'open';
  }, { folder, historicalPath, old, androidStorage });
  const release = () => page.evaluate(() => {
    delete document.body.dataset.holdHistory;
    delete document.body.dataset.blockedHistory;
    window.dispatchEvent(new Event('release-history'));
  });
  await page.getByLabel('Open workout log', { exact: true }).click();
  const journal = page.locator('.rep-journal-modern');
  await expect(journal.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(journal.getByText('Loading workout history…')).toBeVisible();
  await expect(journal.getByText('No sets logged for this day.', { exact: true })).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-blocked-history', 'open');
  await journal.getByRole('button', { name: '+ Log set', exact: true }).click();
  await journal.getByRole('button', { name: exerciseName, exact: true }).click();

  const csvPath = join(vault, 'Rep Journal/Exports/rep-journal.csv');
  const csv = () => readFile(csvPath, 'utf8').catch(() => '');
  const weight = journal.getByLabel('Weight (lb)', { exact: true });
  const reps = journal.getByLabel('Reps', { exact: true });
  const submit = journal.getByRole('button', { name: 'Log set', exact: true });
  const reference = journal.locator('.session-reference').filter({
    has: page.getByRole('heading', { name: 'Today’s sets', exact: true }),
  });
  for (let count = 1; count <= 10; count++) {
    await weight.fill(String(75 + count));
    await reps.fill('5');
    await submit.click();
    await expect(journal.getByText(new RegExp('Set logged.*' + (75 + count) + ' lb'))).toBeVisible();
    await expect(reps).toHaveValue('');
    await expect(reference.getByRole('listitem')).toHaveCount(count);
    await expect(page.locator('body')).toHaveAttribute('data-blocked-history', 'open');
  }

  const daily = (await readImportVault(vault)).data.workouts.filter(({ workout }) => workout.date === day);
  expect(daily).toHaveLength(1);
  const currentPath = `${folder}/${day.slice(0, 7)}.csv`;
  const values = Array.from({ length: 10 }, (_, index) => 76 + index);
  expect(daily[0].workout.sets).toMatchObject(values.map(value => ({ reps: 5, load: { value } })));
  expect(await csv()).not.toContain('85,"lb"');
  await reps.fill('7');
  await release();
  await expect.poll(csv).toContain('85,"lb"');
  await expect(journal.getByRole('heading', { name: 'Previous workout day', exact: true })).toBeVisible();
  await expect(reps).toHaveValue('7');
  await expect(reference.getByRole('listitem')).toContainText(values.map(value => `${value} lb · 5 reps`));
  await expect(reference.getByRole('img', { name: '5-rep PR' })).toHaveCount(10);
  await expect(reps).toBeFocused();
  expect(await csv()).toBe(toCsv((await readImportVault(vault)).data));

  // Make a target edit invisible to a size/mtime cache while the next set is being drafted.
  const mtime = Date.UTC(2024, 0, 1);
  await page.evaluate(async ({ path, mtime }) => {
    const vault = window.app.vault;
    const file = vault.getFileByPath(path);
    if (!file) throw new Error('Expected an indexed workout.');
    await vault.modify(file, await vault.read(file), { mtime });
    await vault.cachedRead(file);
  }, { path: currentPath, mtime });
  const path = join(vault, currentPath);
  const before = await stat(path, { bigint: true });
  const previous = await readFile(path, 'utf8');
  const external = previous.replace(',weight,85,lb,', ',weight,86,lb,');
  expect(external).not.toBe(previous);
  await writeFile(path, external);
  await utimes(path, Number(before.atimeMs) / 1000, mtime / 1000);
  const after = await stat(path, { bigint: true });
  expect(after.mtimeNs).toBe(before.mtimeNs);
  expect(after.size).toBe(before.size);
  await page.evaluate(() => { document.body.dataset.holdHistory = 'save'; });
  await journal.getByRole('button', { name: 'Log set', exact: true }).click();
  await expect(journal.getByText(/Set logged.*7 reps/)).toBeVisible();
  const revised = await readSession(vault, day);
  expect(revised.sets).toHaveLength(11);
  expect(revised.sets[9]).toMatchObject({ load: { value: 86 } });
  await expect(page.locator('body')).toHaveAttribute('data-blocked-history', 'save');
  await release();
  await expect.poll(csv).toContain('86,"lb"');
  expect(await csv()).toBe(toCsv((await readImportVault(vault)).data));
  await journal.getByRole('button', { name: '← Workout log' }).click();
  await expect(journal.getByText('86 lb', { exact: true })).toBeVisible();
}
