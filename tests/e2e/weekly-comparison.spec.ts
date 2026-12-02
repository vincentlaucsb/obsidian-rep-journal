import { expect, type CDPSession, type Locator } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { createWorkout, exerciseFrontmatter, makeId } from '../../src/model.ts';
import { exerciseId, exerciseName, test } from './obsidian.ts';

async function tap(input: CDPSession, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const bounds = await target.boundingBox();
  if (!bounds) throw new Error('Missing weekly chart tap target');
  await input.send('Input.dispatchTouchEvent', {
    type: 'touchStart', touchPoints: [{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }],
  });
  await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('groups weekly reps and weight with separate scales and shared selection', async ({ obsidian: { page, vault } }, testInfo) => {
  const bodyweightName = 'Fixture Push-up';
  const bodyweightId = makeId();
  const bodyweight = exerciseFrontmatter({
    id: bodyweightId, name: bodyweightName, aliases: [], equipment: '', loadMode: 'bodyweight',
    unit: 'lb', archived: false, measurements: ['reps'],
  });
  await writeFile(join(vault, 'Rep Journal', 'Exercises', bodyweightName + '.md'), '---\n' + stringify(bodyweight) + '---\n');
  const firstWeek = '2026-09-07';
  const gapWeek = '2026-09-14';
  const lastWeek = '2026-11-23';
  const workouts = join(vault, 'Rep Journal', 'Workouts', '2026');
  await mkdir(workouts, { recursive: true });
  const screenshotWeek = '2026-10-26';
  for (const [date, weight, reps] of [
    [firstWeek, 100, 5], ['2026-09-21', 135, 10], ['2026-09-28', 115, 12], ['2026-10-05', 185, 8],
    ['2026-10-12', 170, 14], [screenshotWeek, 195, 10], ['2026-11-02', 225, 15],
    ['2026-11-09', 235, 16], ['2026-11-16', 225, 12], [lastWeek, 987.125, 5],
  ] as const) {
    const workout = createWorkout(date);
    workout.sets.push(
      { id: makeId(), exerciseId, exerciseName, load: { mode: 'weight', value: weight, unit: 'lb' }, reps, warmup: false },
      { id: makeId(), exerciseId: bodyweightId, exerciseName: bodyweightName, load: { mode: 'bodyweight' }, reps: 8, warmup: false },
    );
    await writeFile(join(workouts, `${date}-120000.json`), JSON.stringify(workout));
  }

  const { server, origin } = await startStandalone(vault, 0);
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(origin);
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('button', { name: 'Progress', exact: true }).click();
    await page.getByRole('button', { name: exerciseName, exact: true }).click();
    const metric = page.getByRole('combobox', { name: 'Weekly volume metric' });
    await expect(metric).toHaveValue('comparison');
    const weekly = page.getByRole('region', { name: 'Weekly volume', exact: true });
    const plot = weekly.getByRole('group', { name: 'Weekly reps and total weight lifted in lb', exact: true });
    const selected = plot.getByRole('button', { pressed: true });
    const weekPicker = weekly.getByRole('combobox', { name: 'Week of', exact: true });
    const detail = weekly.locator('.weekly-volume-readout');
    const axisLeft = plot.locator('.axis-left');
    const axisRight = plot.locator('.axis-right');

    await expect(plot).toHaveCount(1);
    await expect(plot.getByRole('button')).toHaveCount(12);
    await expect(weekly.locator('style')).toHaveCount(0);
    await expect(axisLeft.locator('.y-tick').filter({ hasText: /^0$/ })).toBeVisible();
    await expect(axisRight.locator('.y-tick').filter({ hasText: /^0$/ })).toBeVisible();
    await expect(axisLeft.locator('.value-axis-title')).toHaveText('Reps');
    await expect(axisRight.locator('.value-axis-title')).toHaveText('Total weight lifted (lb)');
    const repsColor = await plot.locator('.bar-left').first().evaluate(bar => getComputedStyle(bar).fill);
    const weightColor = await plot.locator('.bar-right').first().evaluate(bar => getComputedStyle(bar).fill);
    expect(repsColor).toBe('rgb(36, 88, 165)');
    expect(weightColor).toBe('rgb(156, 61, 10)');
    await expect(axisLeft.locator('.y-tick').first()).toHaveCSS('fill', repsColor);
    await expect(axisRight.locator('.y-tick').first()).toHaveCSS('fill', weightColor);
    await expect(detail.locator('.weekly-volume-reps')).toHaveCSS('color', repsColor);
    await expect(detail.locator('.weekly-volume-weight')).toHaveCSS('color', weightColor);
    await expect(detail).toContainText('4,935.63 lb');
    await expect(weekPicker).toHaveValue(lastWeek);

    async function expectPairedGeometry() {
      const groups = await plot.locator('.bar-category-region').evaluateAll(regions =>
        regions.map(region => {
          const category = region.getAttribute('data-category-index');
          const rect = region.getBoundingClientRect();
          const left = region.parentElement?.querySelector(`.bar-left[data-category-index="${category}"]`)?.getBoundingClientRect();
          const right = region.parentElement?.querySelector(`.bar-right[data-category-index="${category}"]`)?.getBoundingClientRect();
          if (!left || !right) throw new Error(`Missing bars for category ${category}`);
          return {
            slotLeft: rect.left,
            slotRight: rect.right,
            left: { left: left.left, right: left.right, bottom: left.bottom, height: left.height },
            right: { left: right.left, right: right.right, bottom: right.bottom, height: right.height },
          };
        }));
      expect(groups).toHaveLength(12);
      for (const { slotLeft, slotRight, left, right } of groups) {
        expect(left.left).toBeGreaterThan(slotLeft);
        expect(left.right).toBeLessThan(right.left);
        expect(right.right).toBeLessThan(slotRight);
        expect(left.bottom).toBeCloseTo(right.bottom, 1);
      }
      expect(groups[0].left.height).toBeCloseTo(groups[11].left.height, 1);
      expect(groups[11].right.height).toBeGreaterThan(groups[0].right.height * 8);
      expect(groups[1].left.height).toBe(0);
      expect(groups[1].right.height).toBe(0);
    }

    await expectPairedGeometry();
    await page.setViewportSize({ width: 390, height: 844 });
    const input = await page.context().newCDPSession(page);
    try {
      await tap(input, plot.locator('.bar-left[data-category-index="0"]'));
      await expect(selected).toHaveAttribute('data-week', firstWeek);
      await expect(weekPicker).toHaveValue(firstWeek);
      await expect(selected).toHaveCSS('fill-opacity', '0.11');
      await expect(plot.locator('.bar-category-region[data-week="2026-11-23"]')).toHaveCSS('fill', 'rgba(0, 0, 0, 0)');
      await tap(input, plot.locator('.bar-right[data-category-index="11"]'));
      await expect(selected).toHaveAttribute('data-week', lastWeek);
      const gap = plot.getByRole('button', { name: new RegExp(gapWeek) });
      await tap(input, gap);
      await expect(selected).toHaveAttribute('data-week', gapWeek);
      await expect(detail.locator('.weekly-volume-reps')).toHaveText('0 reps');
      await expect(detail.locator('.weekly-volume-weight')).toHaveText('0 lb total weight lifted');
      await gap.focus();
      await gap.press('Home');
      await expect(selected).toHaveAttribute('data-week', firstWeek);
      await expect(selected).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(gap).toBeFocused();
      await expect(gap).toHaveAttribute('aria-pressed', 'true');

      for (const width of [320, 390]) {
        const previousViewBox = await plot.getAttribute('viewBox');
        await page.setViewportSize({ width, height: 844 });
        await expect.poll(() => plot.getAttribute('viewBox')).not.toBe(previousViewBox);
        await expectPairedGeometry();
        await expect(gap).toBeFocused();
        await expect(weekPicker).toHaveValue(gapWeek);
        const labels = await plot.locator('.bar-label').count();
        expect(labels).toBeGreaterThanOrEqual(2);
        expect(labels).toBeLessThanOrEqual(4);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    } finally {
      await input.detach();
    }
    await weekPicker.selectOption(firstWeek);
    await expect(selected).toHaveAttribute('data-week', firstWeek);
    await expect(detail.locator('.weekly-volume-reps')).toHaveText('5 reps');
    await expect(detail.locator('.weekly-volume-weight')).toHaveText('500 lb total weight lifted');
    await weekPicker.focus();
    await weekPicker.selectOption(screenshotWeek);
    await expect(selected).toHaveAttribute('data-week', screenshotWeek);
    await weekly.screenshot({ path: testInfo.outputPath('weekly-volume-390.png') });
    await weekPicker.selectOption(gapWeek);
    const previousViewBox = await plot.getAttribute('viewBox');
    await page.setViewportSize({ width: 410, height: 844 });
    await expect.poll(() => plot.getAttribute('viewBox')).not.toBe(previousViewBox);
    await expect(weekPicker).toBeFocused();
    await expect(weekPicker).toHaveValue(gapWeek);

    await metric.selectOption('reps');
    await expect(weekly.getByRole('img', { name: 'Weekly reps', exact: true })).toBeVisible();
    await metric.selectOption('weight');
    await expect(weekly.getByRole('img', { name: 'Weekly total weight lifted in lb', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Choose exercise', exact: true }).click();
    await page.getByRole('button', { name: bodyweightName, exact: true }).click();
    await expect(metric).toHaveValue('sets');
    await expect(metric.locator('option[value="comparison"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Choose exercise', exact: true }).click();
    await page.getByRole('button', { name: exerciseName, exact: true }).click();
    await expect(metric).toHaveValue('weight');
    await metric.selectOption('comparison');
    await expect(weekPicker).toHaveValue(gapWeek);
    await page.evaluate(() => document.styleSheets[0].insertRule('body { --interactive-accent: #ffff00; }'));
    await expect(plot.locator('.bar-left').first()).toHaveCSS('fill', repsColor);
    await expect(plot.locator('.bar-right').first()).toHaveCSS('fill', weightColor);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(plot.locator('.bar-left').first()).toHaveCSS('fill', 'rgb(140, 182, 255)');
    await expect(plot.locator('.bar-right').first()).toHaveCSS('fill', 'rgb(255, 174, 120)');
    await expect(weekPicker).toHaveValue(gapWeek);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
