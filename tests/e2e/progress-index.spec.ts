import { expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { createWorkout, localDate, makeId } from '../../src/model.ts';
import { serializeWorkoutCsv } from '../../src/workout-csv.ts';
import { exerciseId, exerciseName, test } from './obsidian.ts';
import { monthFile, readMonth } from './workout-files.ts';

test('returning to Log and Progress reuses loaded records until a month changes', async ({ obsidian: { page, vault } }) => {
  const today = localDate();
  const older = '2001-01-01';
  const folder = join(vault, 'Rep Journal', 'Workouts');
  await mkdir(folder, { recursive: true });
  const month = async (date: string, value: number) => {
    const workout = createWorkout(date);
    workout.sets.push({
      id: makeId(), exerciseId, exerciseName, reps: 5, warmup: false, load: { mode: 'weight', value, unit: 'lb' },
    });
    return serializeWorkoutCsv([{ path: date + '.json', workout }]);
  };
  await writeFile(join(folder, 'format.rj'), '{"version":1,"months":[]}');
  await writeFile(monthFile(vault, older), await month(older, 100));
  await writeFile(monthFile(vault, today), await month(today, 110));
  const counts = await page.evaluateHandle(() => {
    const counts = { bodies: 0, metadata: 0 };
    const fs = window.process.getBuiltinModule('node:fs/promises');
    const month = (path: unknown) => /Workouts[\\/]\d{4}-\d{2}\.csv$/.test(String(path));
    fs.readFile = new Proxy(fs.readFile, {
      apply(read, receiver, args: Parameters<typeof fs.readFile>) {
        if (month(args[0])) counts.bodies++;
        return read.apply(receiver, args);
      },
    });
    fs.lstat = new Proxy(fs.lstat, {
      apply(stat, receiver, args: Parameters<typeof fs.lstat>) {
        if (month(args[0])) counts.metadata++;
        return stat.apply(receiver, args);
      },
    });
    return counts;
  });
  const journal = page.locator('.rep-journal-modern');
  const button = (name: string) => journal.getByRole('button', { name, exact: true });
  const badge = journal.getByRole('img', { name: '5-rep PR' });
  await page.getByLabel('Open workout log', { exact: true }).click();
  await expect(badge).toBeVisible();
  const switchTabs = async () => page.evaluate(() => {
    const workspace = window.app.workspace;
    const journal = workspace.getLeavesOfType('rep-journal-today')[0];
    const other = workspace.getLeaf('tab');
    workspace.setActiveLeaf(other);
    workspace.setActiveLeaf(journal);
    other.detach();
  });
  await switchTabs();
  await button(`Log another set for ${exerciseName}`).click();
  await expect(badge).toBeVisible();
  await button('← Workout log').click();
  // Wait for the asynchronous first baseline, including the unopened month.
  const archive = (date: string) => join(vault, 'Rep Journal', 'Workouts', '.history', date.slice(0, 7) + '.csv.zip');
  for (const date of [older, today]) {
    await expect.poll(() => readFile(archive(date), 'hex').catch(() => '')).toMatch(/^504b0304/);
  }
  const initial = await counts.jsonValue();
  expect(initial.bodies).toBeGreaterThanOrEqual(2);
  expect(initial.metadata).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < 2; ++i) {
    await switchTabs();
    await button(`View progress for ${exerciseName}`).click();
    await expect(badge).toBeVisible();
    await button('Back to workout').click();
    await button(`Log another set for ${exerciseName}`).click();
    await expect(badge).toBeVisible();
    await button('← Workout log').click();
    await expect(badge).toBeVisible();
    expect(await counts.jsonValue()).toEqual(initial);
  }
  // Isolate the cache invalidation read from the new independent observation.
  await writeFile(join(vault, '.rep-journal.json'), JSON.stringify({ fileHistory: false }));
  await writeFile(monthFile(vault, older), await month(older, 120));
  await expect(badge).toHaveCount(0);
  await button(`View progress for ${exerciseName}`).click();
  await expect(journal.locator('.progress-session').first()).toContainText('110 lb');
  await expect(badge).toHaveCount(0);
  const refreshed = await counts.jsonValue();
  expect(refreshed.bodies).toBe(initial.bodies + 1);
  expect(refreshed.metadata).toBeGreaterThan(initial.metadata);
});

test('late standalone PR checks update visible rows without disturbing drafts or replaying a toast', async ({ obsidian: { page, vault } }) => {
  const folder = join(vault, 'Rep Journal', 'Workouts');
  await mkdir(folder, { recursive: true });
  const baseline = createWorkout('2001-01-01');
  baseline.sets.push({ id: makeId(), exerciseId, exerciseName, reps: 5, warmup: false, load: { mode: 'weight', value: 90, unit: 'lb' } });
  await writeFile(join(folder, 'baseline.json'), JSON.stringify(baseline));
  const { server, origin } = await startStandalone(vault, 0);
  try {
    // Isolate the save response from the independent file watcher.
    await page.route('**/api/workout-files?*', route => route.fulfill({ json: { cursor: 0, paths: [] } }));
    await page.goto(origin);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const reps = page.getByLabel('Reps', { exact: true });
    const badge = page.getByRole('img', { name: '5-rep PR' });
    const toast = page.locator('.record-toast');
    await button('+ Log set').click();
    await button(exerciseName).click();
    await expect(page.locator('.last-session')).toContainText('90 lb');
    for (const weight of [100, 110]) {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      await page.route('**/api/records', async route => {
        const response = await route.fetch();
        await gate;
        await route.fulfill({ response });
      }, { times: 1 });
      await page.getByLabel('Weight (lb)', { exact: true }).fill(String(weight));
      await reps.fill('5');
      await button('Log set').click();
      await expect(page.locator('.entry-form [role="status"]')).toContainText('Set logged');
      if (weight === 100) {
        await button('← Workout log').click();
        await expect(badge).toHaveCount(0);
        release();
        await expect(badge).toHaveCount(1);
        await expect(toast).toBeEmpty();
        await button(`Log another set for ${exerciseName}`).click();
      } else {
        await reps.fill('7');
        release();
        await expect(badge).toHaveCount(2);
        await expect(toast).toHaveText(`New 5-rep PR! · ${exerciseName} · 110 lb`);
        await expect(reps).toHaveValue('7');
        await expect(reps).toBeFocused();
      }
    }
  } finally {
    server.close();
  }
});

test('Progress uses the loaded ledger, lazy history and exact chart selection at phone width', async ({ obsidian: { page, vault } }) => {
  const folder = join(vault, 'Rep Journal', 'Workouts');
  await mkdir(folder, { recursive: true });
  const today = localDate();
  const workouts = Array.from({ length: 60 }, (_, i) => {
    const date = new Date(Date.parse(today) - i * 86400000).toISOString().slice(0, 10);
    const workout = createWorkout(date);
    workout.sets.push({
      id: makeId(), exerciseId, exerciseName, load: { mode: 'weight', value: 100 + i, unit: 'lb' }, reps: 5, warmup: false,
    });
    return workout;
  });
  const save = (i: number) => writeFile(join(folder, i + '.json'), JSON.stringify(workouts[i]));
  await Promise.all(workouts.map((_, i) => save(i)));
  const { server, origin } = await startStandalone(vault, 0);
  try {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (!request.url().startsWith(origin + '/') || request.url().startsWith(origin + '/api/progress')) errors.push(request.url());
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Menu').click();
    await button('Progress').click();
    await button(exerciseName).click();
    const plot = page.locator('.strength-chart-plot');
    const markers = plot.locator('.line-marker');
    await expect(markers).toHaveCount(60);
    const original = await plot.locator('svg[data-svgplot]').elementHandle();
    const history = page.locator('.progress-session');
    await expect(history).toHaveCount(50);
    await expect(history.locator('li')).toHaveCount(1);
    await history.nth(1).locator('summary').press('Enter');
    await expect(history.nth(1).locator('li')).toContainText('101 lb');
    await button('Show older sessions').click();
    await expect(history).toHaveCount(60);
    await history.last().locator('summary').click();
    await expect(history.last().locator('li')).toContainText('159 lb');
    await markers.nth(15).dispatchEvent('click');
    await expect(markers.nth(15)).toHaveClass(/is-selected/);
    await button('Previous estimated 1RM').press('Enter');
    await expect(markers.nth(14)).toHaveClass(/is-selected/);
    await button('Next estimated 1RM').press('Enter');
    await expect(markers.nth(15)).toHaveClass(/is-selected/);
    expect(await original.evaluate(svg => svg.isConnected)).toBe(true);
    await page.locator('.strength-chart-ranges').evaluate(group => {
      for (const range of ['1 week', 'All time', '1 month', '1 week']) {
        group.querySelector<HTMLButtonElement>('[aria-label="' + range + '"]')!.click();
      }
    });
    await expect(markers).toHaveCount(8);
    await expect(plot.locator('svg[data-svgplot]')).toHaveCount(1);
    await expect(plot.locator('.is-selected')).toHaveCount(1);
    const detail = page.locator('.strength-chart-detail');
    await expect(detail).toContainText('100 lb');
    const files = await readMonth(vault, today);
    const latest = files.find(file => file.workout.id === workouts[0].id)!;
    latest.workout.sets[0].load = { mode: 'weight', value: 200, unit: 'lb' };
    await writeFile(monthFile(vault, today), await serializeWorkoutCsv(files));
    await expect(detail).toContainText('200 lb');
    await expect(history.first().locator('li')).toContainText('200 lb');
    const badge = page.getByRole('img', { name: '5-rep PR' });
    await expect(badge).toBeVisible();
    const reads: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (/^\/api\/(journal|progress|records|workout-changes)/.test(path)) reads.push(path);
    });
    await button('Rep Journal, Today').click();
    for (let i = 0; i < 2; i++) {
      await button(`Log another set for ${exerciseName}`).click();
      await expect(badge).toBeVisible();
      await button('← Workout log').click();
      await button(`View progress for ${exerciseName}`).click();
      await expect(badge).toBeVisible();
      await button('Back to workout').click();
      await expect(badge).toBeVisible();
      expect(reads).toEqual([]);
    }
    expect(errors).toEqual([]);
  } finally {
    server.close();
  }
});
