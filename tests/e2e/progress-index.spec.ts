import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { createWorkout, localDate, makeId } from '../../src/model.ts';
import { serializeWorkoutCsv } from '../../src/workout-csv.ts';
import { exerciseId, exerciseName, test } from './obsidian.ts';
import { monthFile, readMonth } from './workout-files.ts';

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
    expect(errors).toEqual([]);
  } finally {
    server.close();
  }
});
