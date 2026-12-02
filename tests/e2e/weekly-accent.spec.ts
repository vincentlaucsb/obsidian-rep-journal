import { expect, type Locator } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createWorkout, makeId } from '../../src/model.ts';
import { exerciseId, exerciseName, test } from './obsidian.ts';

async function readPalette(chart: Locator) {
  return chart.evaluate(element => {
    const document = element.ownerDocument;
    const view = document.defaultView;
    const workspace = element.closest('.rep-journal-modern');
    const canvas = new OffscreenCanvas(1, 1).getContext('2d');
    if (!view || !workspace || !canvas) throw new Error('Missing chart color context');
    const probe = document.body.createSpan();
    function rgb(color: string) {
      canvas!.clearRect(0, 0, 1, 1);
      canvas!.fillStyle = color;
      canvas!.fillRect(0, 0, 1, 1);
      return [...canvas!.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }
    function oklch(color: string) {
      probe.style.color = `oklch(from ${color} l c h)`;
      const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)/.exec(view!.getComputedStyle(probe).color);
      if (!match) throw new Error(`No OKLCH coordinates for ${color}`);
      return { lightness: Number(match[1]), chroma: Number(match[2]), hue: Number(match[3]) };
    }
    function color(selector: string, property: 'color' | 'fill' | 'stroke') {
      const node = element.querySelector(selector);
      if (!node) throw new Error(`Missing ${selector}`);
      return view!.getComputedStyle(node)[property];
    }
    function series(side: 'left' | 'right', metric: 'reps' | 'weight') {
      const bar = color(`.bar-${side}`, 'fill');
      return {
        bar: rgb(bar),
        opacity: Number(/\/ ([\d.]+)\)/.exec(bar)?.[1] ?? '1'),
        title: rgb(color(`.axis-${side} .value-axis-title`, 'fill')),
        tick: rgb(color(`.axis-${side} .y-tick`, 'fill')),
        axis: rgb(color(`.axis-${side} .value-axis-mark`, 'stroke')),
        readout: rgb(color(`.weekly-volume-${metric}`, 'color')),
        coordinates: oklch(bar),
      };
    }
    try {
      const accent = view.getComputedStyle(element).getPropertyValue('--interactive-accent').trim();
      return {
        accent: rgb(accent),
        accentCoordinates: oklch(accent),
        dark: document.body.classList.contains('theme-dark'),
        background: rgb(view.getComputedStyle(workspace).backgroundColor),
        reps: series('left', 'reps'),
        weight: series('right', 'weight'),
      };
    } finally {
      probe.remove();
    }
  });
}

function hueDifference(first: number, second: number) {
  return Math.abs((((first - second) % 360) + 540) % 360 - 180);
}

function contrast(rgb: number[], background: number[]) {
  function luminance(color: number[]) {
    const linear = color.map(channel => {
      const srgb = channel / 255;
      return srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4;
    });
    return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
  }
  const first = luminance(rgb);
  const second = luminance(background);
  return (Math.max(first, second) + .05) / (Math.min(first, second) + .05);
}

test('live Obsidian appearance changes recolor weekly comparison without resetting its week', async ({ obsidian: { page, vault } }) => {
  const firstWeek = '2026-11-09';
  const selectedWeek = '2026-11-16';
  const workouts = join(vault, 'Rep Journal', 'Workouts', '2026');
  await mkdir(workouts, { recursive: true });
  for (const date of [firstWeek, '2026-11-23']) {
    const workout = createWorkout(date);
    workout.sets.push({
      id: makeId(), exerciseId, exerciseName, load: { mode: 'weight', unit: 'lb', value: 100 }, reps: 5, warmup: false,
    });
    await writeFile(join(workouts, `${date}-120000.json`), JSON.stringify(workout));
  }

  await page.getByLabel('Open workout log', { exact: true }).click();
  const journal = page.locator('.rep-journal-modern');
  await journal.getByRole('button', { name: 'Menu', exact: true }).click();
  await journal.getByRole('button', { name: 'Progress', exact: true }).click();
  await journal.getByRole('button', { name: exerciseName, exact: true }).click();
  const chart = journal.getByRole('region', { name: 'Weekly volume', exact: true });
  const week = chart.getByRole('combobox', { name: 'Week of', exact: true });
  await week.selectOption(selectedWeek);
  await expect(chart.getByRole('button', { pressed: true })).toHaveAttribute('data-week', selectedWeek);
  const originalPlot = await chart.getByRole('group', { name: 'Weekly reps and total weight lifted in lb' }).elementHandle();

  const settingsIcon = page.locator('.clickable-icon:has(.lucide-settings)').filter({ visible: true });
  const [settings] = await Promise.all([page.context().waitForEvent('page'), settingsIcon.click()]);
  await settings.getByText('Appearance', { exact: true }).click();
  const appearanceRow = (name: string) => settings.locator('.setting-item')
    .filter({ has: settings.getByText(name, { exact: true }) });
  const scheme = appearanceRow('Base color scheme').locator('select:not([aria-hidden])');
  const accentInput = appearanceRow('Accent color').locator('input[type=color]');

  try {
    for (const dark of [false, true]) {
      await scheme.selectOption(dark ? 'obsidian' : 'moonstone');
      await expect(page.locator('body')).toHaveClass(dark ? /theme-dark/ : /theme-light/);

      for (const { hex, neutral } of [
        { hex: '#ffff00', neutral: false },
        { hex: '#9846da', neutral: false },
        { hex: '#080121', neutral: false },
        { hex: '#80776a', neutral: true },
        { hex: '#827866', neutral: false },
        { hex: '#fffefd', neutral: true },
        { hex: '#000000', neutral: true },
      ]) {
        const previous = (await readPalette(chart)).accent;
        await accentInput.fill(hex);
        await expect(accentInput).toHaveValue(hex);
        await expect.poll(async () => (await readPalette(chart)).accent).not.toEqual(previous);
        const palette = await readPalette(chart);
        expect(palette.dark).toEqual(dark);
        for (const { bar, tick, title, axis, readout, opacity } of [palette.reps, palette.weight]) {
          expect(opacity).toBe(1);
          expect([tick, title, axis, readout]).toEqual([bar, bar, bar, bar]);
          expect(contrast(bar, palette.background), `${hex} ${dark ? 'dark' : 'light'}`).toBeGreaterThanOrEqual(4.5);
        }
        if (neutral) {
          expect(palette.accentCoordinates.chroma).toBeLessThanOrEqual(.025);
          expect(palette.reps.bar).toEqual(dark ? [140, 182, 255] : [36, 88, 165]);
          expect(palette.weight.bar).toEqual(dark ? [255, 174, 120] : [156, 61, 10]);
        } else {
          expect(palette.accentCoordinates.chroma).toBeGreaterThan(.025);
          expect(hueDifference(palette.reps.coordinates.hue, palette.accentCoordinates.hue)).toBeLessThan(.1);
          expect(hueDifference(palette.reps.coordinates.hue, palette.weight.coordinates.hue)).toBeCloseTo(180, 1);
        }
        await expect(week).toHaveValue(selectedWeek);
        await expect(chart.getByRole('button', { pressed: true })).toHaveAttribute('data-week', selectedWeek);
        expect(await originalPlot.evaluate(plot => plot.isConnected)).toBe(true);
      }
    }
    // Theme authors can use a translucent interactive accent even though the native picker only accepts opaque colors.
    await page.locator('body').evaluate(body => body.setCssProps({ '--interactive-accent': 'rgb(255 255 0 / .2)' }));
    const translucent = await readPalette(chart);
    expect(translucent.reps.opacity).toBe(1);
    expect(translucent.weight.opacity).toBe(1);
    expect(hueDifference(translucent.reps.coordinates.hue, translucent.accentCoordinates.hue)).toBeLessThan(.1);
    expect(hueDifference(translucent.reps.coordinates.hue, translucent.weight.coordinates.hue)).toBeCloseTo(180, 1);
    await expect(week).toHaveValue(selectedWeek);
  } finally {
    await settings.close();
  }
});
