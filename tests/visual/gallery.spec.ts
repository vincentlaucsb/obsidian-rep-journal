import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { stringify } from 'yaml';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { exerciseFrontmatter, type WorkoutSet } from '../../src/model.ts';

const today = '2026-12-17';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const names = ['Bench Press', 'Back Squat', 'Road Cycling', 'Pull-up', 'Overhead Press'];

async function seed(vault: string) {
  const root = join(vault, 'Rep Journal');
  for (const folder of ['Exercises', 'Workouts', 'Splits']) await mkdir(join(root, folder), { recursive: true });
  for (const [i, name] of names.entries()) {
    const frontmatter = exerciseFrontmatter({
      name, id: id(i), aliases: i === 1 ? ['High bar squat'] : [], archived: i === 4,
      loadMode: i === 3 ? 'bodyweight' : 'weight', unit: 'lb', equipment: i === 2 ? 'Bike' : 'Barbell',
      measurements: i === 2 ? ['time', 'distance'] : ['weight', 'reps'],
      tags: [{ group: 'activity', name: i === 2 ? 'Cardio' : 'Strength' }],
    });
    await writeFile(join(root, 'Exercises', name + '.md'), '---\n' + stringify(frontmatter) + '---\n');
  }
  await writeFile(join(vault, 'Upper body.md'), '# Upper body\n\n## Warmup\n### Bench Press\n10 reps\n\n## Work\n### Bench Press\n5 reps\n### Pull-up\n8 reps\n');
  await writeFile(join(root, 'Splits', 'Strength.md'), '# Strength\n\n1. [[Upper body]]\n2. Rest:Easy walk\n');
  for (let i = 0; i < 60; ++i) {
    const date = new Date(Date.parse(today) - i * 3 * 86400000).toISOString().slice(0, 10);
    const sets: WorkoutSet[] = [0, 1, 2].map(j => ({
      id: id(1000 + i * 10 + j), exerciseId: id(0), exerciseName: names[0], warmup: !j,
      reps: j === 0 ? 10 : j === 2 && i % 11 === 3 ? 1 : 5,
      load: { mode: 'weight', unit: 'lb', value: j === 0 ? 95 : 180 - Math.floor(i / 2) + 5 * j - i % 7 },
    }));
    if (!i) sets.push(
      { id: id(5000), exerciseId: id(1), exerciseName: names[1], warmup: false, reps: 6, load: { mode: 'weight', value: 225, unit: 'lb' } },
      { id: id(5001), exerciseId: id(2), exerciseName: names[2], warmup: false, durationSeconds: 3600,
        distance: { value: 15, unit: 'mi' }, cardio: { zoneSeconds: [300, 1200, 900, 900, 300], moderateMinutes: 30, vigorousMinutes: 20 } },
    );
    await writeFile(join(root, 'Workouts', date + '.json'), JSON.stringify({
      schemaVersion: 2, id: id(100 + i), date, createdAt: date + 'T09:00:00.000Z', notes: '', sets,
    }));
  }
}

test('journal gallery', async ({ page }, info) => {
  const vault = await mkdtemp(join(tmpdir(), 'rep-visual-'));
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const menu = async (name: string) => {
    await button('Menu').click();
    await page.locator('nav').getByRole('button', { name, exact: true }).click();
  };
  const capture = async (name: string, position: 'top' | 'bottom' | '.strength-chart' | '.progress-history' = 'top') => {
    await test.step(name, async () => {
      await page.mouse.move(0, 0);
      await page.evaluate(async position => {
        await document.fonts.ready;
        if (position === 'bottom' || position === 'top') window.scrollTo(0, position === 'top' ? 0 : document.body.scrollHeight);
        else {
          const header = document.querySelector('.masthead')!.getBoundingClientRect();
          window.scrollBy(0, document.querySelector(position)!.getBoundingClientRect().top - header.bottom - 12);
        }
      }, position);
      await expect.soft(page).toHaveScreenshot(name + '.png');
      await info.attach(name, { body: await page.screenshot({ caret: 'hide' }), contentType: 'image/png' });
    });
  };
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 17, 12) });
  const empty = join(vault, 'empty');
  const populated = join(vault, 'populated');
  await mkdir(empty);
  let app = await startStandalone(empty, 0);
  try {
    await page.clock.setFixedTime(new Date(today + 'T12:00:00Z'));
    await page.goto(app.origin);
    await expect(button('Follow a plan')).toBeVisible();
    await capture('empty');
    await page.goto('about:blank');
    await new Promise<void>(resolve => app.server.close(() => resolve()));
    // Exercise first-open migration in a distinct legacy vault.
    await seed(populated);
    app = await startStandalone(populated, 0);
    await page.goto(app.origin);
    await expect(button('View progress for Bench Press')).toBeVisible();
    await capture('workout');
    await button('Edit set 2 for Bench Press').click();
    await capture('edit-set');
    await button('Rep Journal, Today').click();
    await button('Log another set for Bench Press').click();
    await capture('log-set');
    await button('Calendar').click();
    await capture('calendar');
    await button('Exercises').click();
    await capture('exercises');
    await button('Bench Press').click();
    await capture('edit-exercise');
    await menu('Plans');
    const plan = page.getByRole('button', { name: /^Upper body/ });
    await expect(plan).toBeVisible();
    await expect(button('Activate Strength')).toBeVisible();
    await capture('plans');
    await plan.click();
    await expect(button('Start plan')).toBeVisible();
    await capture('plan');
    await menu('Weekly summary');
    await expect(page.locator('.pie-slice')).toHaveCount(5);
    await capture('weekly');
    await menu('Progress');
    await expect(button('Bench Press')).toBeVisible();
    await capture('progress-picker');
    await button('Bench Press').click();
    const markers = page.locator('.strength-chart-plot .line-marker');
    await expect(markers).toHaveCount(60);
    await expect(page.locator('.weekly-volume-plot svg[data-svgplot]')).toBeVisible();
    await capture('progress');
    await page.getByRole('button', { name: '1 month', exact: true }).click();
    await expect(markers).toHaveCount(11);
    await markers.nth(3).dispatchEvent('click');
    await expect(markers.nth(3)).toHaveClass(/is-selected/);
    await capture('selected-point', '.strength-chart');
    await page.locator('.progress-session summary').nth(1).click();
    await expect(page.locator('.progress-session').nth(1).locator('li')).toHaveCount(3);
    await capture('history', '.progress-history');
    await capture('older-sessions', 'bottom');
    await menu('Export');
    await expect(button('Export CSV')).toBeVisible();
    await capture('export');
    await menu('Settings');
    await capture('settings');
    expect(errors).toEqual([]);
  } finally {
    mock.timers.reset();
    await page.close();
    if (app.server.listening) await new Promise<void>(resolve => app.server.close(() => resolve()));
    await rm(vault, { recursive: true, force: true });
  }
});
