import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createWorkout, makeId } from '../../src/model.ts';
import { exerciseId, exerciseName, test } from './obsidian.ts';

test('CLI exports every Progress chart as a standalone SVG without opening Progress', async ({ obsidian: { page, vault } }) => {
  const folder = join(vault, 'Rep Journal', 'Workouts', '2026');
  await mkdir(folder, { recursive: true });
  for (const date of ['2026-09-07', '2026-09-21']) {
    const workout = createWorkout(date);
    workout.sets.push({
      id: makeId(), exerciseId, exerciseName, reps: 5, warmup: false, load: { mode: 'weight', unit: 'lb', value: 100 },
    });
    await writeFile(join(folder, date + '-120000.json'), JSON.stringify(workout));
  }
  const exportSvg = (chart: string, ...args: string[]) => page.evaluate(({ chart, args, exerciseId }) =>
    window.handleCli(['rep-journal:progress', 'exercise=' + exerciseId, 'format=svg', 'chart=' + chart, ...args]),
  { chart, args, exerciseId });
  await expect(page.locator('.rep-journal-modern')).toHaveCount(0);
  const exports = [];
  for (const chart of ['strength', 'weekly-sets', 'weekly-reps', 'weekly-weight', 'weekly-comparison']) {
    exports.push({ chart, source: await exportSvg(chart, ...(chart === 'strength' ? ['range=Max'] : [])) });
  }
  const filtered = await exportSvg('weekly-weight', 'since=2026-09-15');
  await expect(exportSvg('strength', 'since=2026-12-31')).rejects.toThrow('No strength data');
  await expect(exportSvg('unknown')).rejects.toThrow('Choose chart=');
  await expect(page.locator('.rep-journal-modern')).toHaveCount(0);
  // Navigate the disposable Electron window to each standalone SVG document.
  await page.route(/^https?:/, route => route.abort('internetdisconnected'));
  for (const { chart, source } of exports) {
    expect(source.trimStart()).toMatch(/^<svg\b/);
    await page.goto('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source));
    await expect(page.locator('parsererror')).toHaveCount(0);
    const root = page.locator('svg').first();
    await expect(root).toHaveAttribute('aria-label', new RegExp(exerciseName));
    await expect(root.locator('script, style, foreignObject')).toHaveCount(0);
    if (chart === 'strength') {
      await expect(root.locator('.line-marker')).toHaveCount(2);
      await expect(root.locator('.line-band [stroke-dasharray]').last()).toHaveAttribute('stroke-dasharray', /5/);
      await expect(root.locator('.line-series')).not.toHaveCSS('stroke', 'none');
      expect(await root.locator('.line-marker').first().evaluate(node => {
        const href = node.getAttribute('href');
        return href?.startsWith('#') && !!node.ownerDocument.getElementById(href.slice(1));
      })).toBe(true);
    } else if (chart === 'weekly-comparison') {
      await expect(root.locator('.bar-left')).toHaveCount(3);
      await expect(root.locator('.bar-right')).toHaveCount(3);
      const reps = await root.locator('.bar-left').first().evaluate(node => getComputedStyle(node).fill);
      await expect(root.locator('.bar-right').first()).not.toHaveCSS('fill', reps);
      await expect(root.locator('desc')).toContainText('2026-09-14: 0 reps, 0 lb');
    } else {
      await expect(root.locator('.bar')).toHaveCount(3);
      await expect(root.locator('desc')).toContainText(chart === 'weekly-weight' ? '500 lb' : chart === 'weekly-reps' ? '5 reps' : '1 sets');
    }
  }
  await page.goto('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(filtered));
  await expect(page.locator('.bar')).toHaveCount(1);
});
