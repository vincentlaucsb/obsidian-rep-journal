import { expect } from '@playwright/test';
import { readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readImportVault } from '../../scripts/import-vault.ts';
import { toCsv } from '../../src/exports.ts';
import { changeWorkout, createWorkout, localDate, makeId, type WorkoutSet } from '../../src/model.ts';
import { serializeWorkoutCsv } from '../../src/workout-csv.ts';
import { exerciseId, exerciseName, test } from './obsidian.ts';

declare global {
  interface Window {
    updateJournalFilesFromDisk(): Promise<void>;
  }
}

test('rediscovers and opens a plan edited with its previous timestamp', async ({ obsidian: { page } }) => {
  const path = 'Templates/Strength.md';
  const title = 'Quiet practice';
  const previous = `# ${title}\n\n## Main\n\n### ${exerciseName.replace('Bench', 'Pinch')}\n5 slow reps\n`;
  const updated = `# ${title}\n\n## Main\n\n### ${exerciseName}\n7 slow reps\n`;
  expect(updated).toHaveLength(previous.length);
  await page.evaluate(async ({ path, previous }) => {
    const { vault } = window.app;
    await vault.createFolder('Templates');
    await vault.create(path, previous);
  }, { path, previous });

  const journal = page.locator('.rep-journal-modern');
  await page.getByLabel('Open workout log', { exact: true }).click();
  await journal.getByRole('button', { name: 'Follow a plan', exact: true }).click();
  await expect(journal.getByText('No Markdown workout plans found.', { exact: true })).toBeVisible();
  await journal.getByRole('button', { name: '← Workout log', exact: true }).click();
  await page.evaluate(async ({ path, updated }) => {
    const { vault } = window.app;
    const file = vault.getFileByPath(path);
    if (!file) throw new Error('Expected the fixture plan note.');
    const { mtime } = file.stat;
    await vault.modify(file, updated, { mtime });
    if (file.stat.mtime !== mtime) throw new Error('The fixture did not keep the original timestamp.');
  }, { path, updated });

  await journal.getByRole('button', { name: 'Follow a plan', exact: true }).click();
  await journal.getByRole('button', { name: new RegExp(title) }).click();
  await expect(journal.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect(journal.getByText('7 slow reps', { exact: true })).toBeVisible();
});

test('manual plans and timestamp-preserving exercise edits refresh without reopening the journal', async ({ obsidian: { page, vault } }) => {
  const planPath = 'Training.md';
  const exercisePath = `Rep Journal/Exercises/${exerciseName}.md`;
  const plan = `# Upper body\n\n## Main\n\n### ${exerciseName}\n\n5 reps\n`;
  const mtime = Date.UTC(2024, 0, 1);
  await page.evaluate(async ({ planPath, plan, exercisePath, mtime }) => {
    const { vault } = window.app;
    await vault.create(planPath, plan);
    const note = vault.getFileByPath(exercisePath)!;
    await vault.modify(note, await vault.read(note), { mtime });
    await vault.cachedRead(note);
  }, { planPath, plan, exercisePath, mtime });
  await page.getByLabel('Open workout log', { exact: true }).click();
  const journal = page.locator('.rep-journal-modern');
  await journal.getByRole('button', { name: 'Follow a plan' }).click();
  await journal.getByRole('button', { name: /Training\.md/ }).click();
  await journal.getByRole('button', { name: 'Start plan', exact: true }).click();
  const banner = journal.locator('.plan-banner');
  await expect(banner).toContainText('Upper body');
  await page.evaluate(async ({ planPath, plan }) => {
    const { vault, workspace } = window.app;
    const journal = workspace.getLeavesOfType('rep-journal-today')[0];
    const other = workspace.getLeaf('tab');
    workspace.setActiveLeaf(other);
    await vault.modify(vault.getFileByPath(planPath)!, plan.replace('Upper body', 'Revised training'));
    workspace.setActiveLeaf(journal);
    other.detach();
  }, { planPath, plan });
  await expect(banner).toContainText('Revised training');
  await page.evaluate(async path => {
    const { vault, fileManager } = window.app;
    await fileManager.trashFile(vault.getFileByPath(path)!);
  }, planPath);
  await expect(banner).toHaveCount(0);

  await journal.getByRole('button', { name: 'Exercises', exact: true }).click();
  await expect(journal.getByRole('button', { name: exerciseName, exact: true })).toBeVisible();
  const target = join(vault, exercisePath);
  const text = await readFile(target, 'utf8');
  const renamed = exerciseName.replace('Bench', 'Floor');
  await writeFile(target, text.replace(exerciseName, renamed));
  await utimes(target, mtime / 1000, mtime / 1000);
  await expect(journal.getByRole('button', { name: renamed, exact: true })).toBeVisible();
});

test('automatic CSV includes timestamp-preserved external edits made during a workout save', async ({ obsidian: { page, vault } }) => {
  const folder = 'Rep Journal/Workouts';
  const exercisePath = `Rep Journal/Exercises/${exerciseName}.md`;
  const renamedExercise = exerciseName.replace('Press', 'Raise');
  const day = localDate();
  const historicalDay = '2000-01-01';
  const set: WorkoutSet = { id: makeId(), exerciseId, exerciseName, reps: 8,
    load: { mode: 'weight', value: 135, unit: 'lb' }, warmup: false };
  const historical = changeWorkout(createWorkout(historicalDay), { kind: 'add', set });
  const current = changeWorkout(createWorkout(day), { kind: 'add', set: { ...set, id: makeId(), reps: 4 } });
  const historicalPath = `${folder}/${historicalDay.slice(0, 7)}.csv`;
  const currentPath = `${folder}/${day.slice(0, 7)}.csv`;
  const mtime = Date.UTC(2024, 0, 1);
  await page.evaluate(async ({ folder, historicalPath, currentPath, exercisePath, historical, current, mtime }) => {
    const { vault } = window.app;
    await vault.createFolder(folder);
    const old = await vault.create(historicalPath, historical, { mtime });
    await vault.create(currentPath, current);
    await vault.create(folder + '/format.rj', '{"version":1,"months":[]}');
    const exercise = vault.getFileByPath(exercisePath);
    if (!exercise || vault.getFileByPath(historicalPath) !== old) throw new Error('Expected indexed fixture records.');
    await vault.modify(exercise, await vault.cachedRead(exercise), { mtime });
    await vault.cachedRead(old);
    await vault.cachedRead(exercise);

    const fs = window.process.getBuiltinModule('node:fs/promises');
    const rename = fs.rename.bind(fs);
    fs.rename = async (from, to) => {
      if (String(to).split('\\').join('/').endsWith('/' + currentPath)) await window.updateJournalFilesFromDisk();
      await rename(from, to);
    };
  }, {
    folder, historicalPath, currentPath, exercisePath, mtime,
    historical: await serializeWorkoutCsv([{ path: historicalDay + '.json', workout: historical }]),
    current: await serializeWorkoutCsv([{ path: day + '.json', workout: current }]),
  });

  async function replaceWithoutChangingMtime(path: string, previous: string, replacement: string) {
    const target = join(vault, path);
    const before = await stat(target, { bigint: true });
    const text = await readFile(target, 'utf8');
    const updated = text.replace(previous, replacement);
    expect(updated).not.toBe(text);
    expect(updated).toHaveLength(text.length);
    await writeFile(target, updated);
    await utimes(target, Number(before.atimeMs) / 1000, mtime / 1000);
    const after = await stat(target, { bigint: true });
    expect(after.mtimeNs).toBe(before.mtimeNs);
    expect(after.size).toBe(before.size);
  }

  await page.exposeFunction('updateJournalFilesFromDisk', async () => {
    await replaceWithoutChangingMtime(historicalPath, ',8,weight,', ',9,weight,');
    await replaceWithoutChangingMtime(exercisePath, exerciseName, renamedExercise);
  });
  const journal = page.locator('.rep-journal-modern');
  await page.getByLabel('Open workout log', { exact: true }).click();
  await journal.getByRole('button', { name: `Edit set 1 for ${exerciseName}`, exact: true }).click();
  await journal.getByLabel('Reps', { exact: true }).fill('5');
  await journal.getByRole('button', { name: 'Save set', exact: true }).click();
  const csvPath = join(vault, 'Rep Journal/Exports/rep-journal.csv');
  const csv = () => readFile(csvPath, 'utf8').catch(() => '');
  await expect.poll(csv).toContain(`"${renamedExercise}",9,"weight"`);
  expect(await csv()).toContain(`"${renamedExercise}",5,"weight"`);
  expect(await csv()).toBe(toCsv((await readImportVault(vault)).data));
});
