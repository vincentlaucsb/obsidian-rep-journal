import { expect, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { changeWorkout, createWorkout, localDate, makeId, type WorkoutSet } from '../../src/model.ts';
import { serializeWorkoutCsv } from '../../src/workout-csv.ts';
import { exerciseName, test } from './obsidian.ts';
import { monthFile, readMonth } from './workout-files.ts';

function mondayWeeksAgo(weeks: number): string {
  const today = new Date(localDate() + 'T00:00:00Z');
  today.setUTCDate(today.getUTCDate() - (today.getUTCDay() + 6) % 7 - weeks * 7);
  return today.toISOString().slice(0, 10);
}

async function seedCardio(vault: string) {
  const exerciseId = makeId();
  const dir = join(vault, 'Rep Journal', 'Workouts');
  await mkdir(dir, { recursive: true });
  const add = async (date: string, cardio?: WorkoutSet['cardio']) => {
    const workout = changeWorkout(createWorkout(date), { kind: 'add', set: {
      id: makeId(), exerciseId, exerciseName: 'Road Cycling', warmup: false, durationSeconds: 7200,
      distance: { value: 40, unit: 'km' }, cardio,
    } });
    const path = join(dir, workout.id + '.json');
    await writeFile(path, JSON.stringify(workout));
    return workout;
  };
  await add(localDate(), { zoneSeconds: [720, 3960, 1440, 720, 360], moderateMinutes: 65, vigorousMinutes: 25 });
  const uncoveredWorkout = await add(mondayWeeksAgo(0));
  await add(mondayWeeksAgo(1), { zoneSeconds: [0, 2700, null, null, null], moderateMinutes: 0, vigorousMinutes: 0 });
  await add(mondayWeeksAgo(2), { zoneSeconds: [0, 0, 0, 0, 0] });
  await add(mondayWeeksAgo(3));
  return async () => {
    // A corrupt partition affects all sessions it contains. Remove the
    // uncovered session and break a different month to exercise partial totals.
    const files = await readMonth(vault, uncoveredWorkout.date);
    const remaining = files.filter(file => file.workout.id !== uncoveredWorkout.id);
    await writeFile(monthFile(vault, '2001-01'), 'incomplete');
    await writeFile(monthFile(vault, uncoveredWorkout.date), await serializeWorkoutCsv(remaining));
  };
}

async function showWeekly(journal: Locator) {
  const snapshot = journal.getByRole('region', { name: 'This week', exact: true });
  await expect(snapshot).toContainText('120 min in zones');
  await expect(snapshot).toContainText('115 min intensity credit');
  await snapshot.getByRole('button', { name: 'Weekly summary', exact: true }).click();
  await expect(journal.getByRole('heading', { name: 'Weekly summary', exact: true })).toBeVisible();
  const card = journal.getByRole('region', { name: 'Heart-rate zones and intensity', exact: true });
  const paths = card.locator('path.pie-slice');
  await expect(paths).toHaveCount(5);
  await expect.poll(() => paths.evaluateAll((slices) => slices.map((slice) => getComputedStyle(slice).fill))).toEqual([
    'rgb(133, 150, 163)', 'rgb(63, 156, 153)', 'rgb(209, 172, 82)', 'rgb(213, 128, 81)', 'rgb(189, 97, 109)',
  ]);
  await expect(card.locator('.pie-center-total')).toHaveText(/^120(?:\.0)? min$/);
  await expect(card.locator('.pie-center-label')).toHaveText('in zones');
  await expect(card.getByText('Zone data for 1 of 2 cardio sessions')).toBeVisible();
  await expect(card.getByRole('region', { name: 'Weekly intensity minutes', exact: true })).toContainText('115 min');
  await expect(card.getByText('65 moderate min + 25 vigorous min × 2')).toBeVisible();
  await expect(card.getByText('Intensity data for 1 of 2 cardio sessions')).toBeVisible();
  return card;
}

async function verifyOtherWeeks(journal: Locator, card: Locator) {
  const week = journal.getByRole('combobox', { name: 'Week starting Monday', exact: true });
  await week.selectOption(mondayWeeksAgo(1));
  const slice = card.locator('path.pie-slice');
  await expect(slice).toHaveCount(1);
  await expect.poll(() => slice.evaluate((path) => getComputedStyle(path).fill)).toBe('rgb(63, 156, 153)');
  expect((await slice.getAttribute('d'))?.match(/[Aa]/g)?.length).toBeGreaterThanOrEqual(4);
  await expect(card.locator('.pie-center-total')).toHaveText(/^45(?:\.0)? min$/);
  await expect(card.getByRole('listitem').filter({ hasText: 'Zone 1' })).toContainText('0 min');
  await expect(card.getByRole('listitem').filter({ hasText: 'Zone 2' })).toContainText('100%');
  await expect(card.getByRole('listitem').filter({ hasText: 'Zone 3' })).toContainText('Not recorded');
  await expect(card.getByRole('region', { name: 'Weekly intensity minutes', exact: true })).toContainText('0 min');
  await week.selectOption(mondayWeeksAgo(2));
  await expect(card.getByText('0 min in zones', { exact: true })).toBeVisible();
  await expect(card.locator('path.pie-slice')).toHaveCount(0);
  await expect(card.getByRole('region', { name: 'Weekly intensity minutes', exact: true })).toContainText('Not recorded');
  await week.selectOption(mondayWeeksAgo(3));
  await expect(card.getByText('No heart-rate zone data for this week.')).toBeVisible();
  await expect(card.getByText('Zone data for 0 of 1 cardio sessions')).toBeVisible();
  await expect(card.getByRole('listitem')).toHaveCount(0);
}

async function sizing(page: Page, card: Locator) {
  const ring = card.locator('.weekly-cardio-ring svg');
  const cardBox = await card.boundingBox();
  const ringBox = await ring.boundingBox();
  expect(cardBox?.width).toBeGreaterThan(0);
  expect(ringBox?.width).toBeGreaterThan(0);
  expect(ringBox?.width).toBeLessThan(cardBox?.width ?? 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => document.documentElement.clientWidth));
}

async function verifyPendingNavigation(page: Page, journal: Locator) {
  const request = '**/api/weekly-cardio?week=*';
  let allowResponse!: () => void;
  const responseAllowed = new Promise<void>((resolve) => { allowResponse = resolve; });
  await page.route(request, async (route) => {
    await responseAllowed;
    await route.continue();
  }, { times: 1 });
  try {
    const requested = page.waitForRequest(request);
    await journal.getByRole('combobox', { name: 'Week starting Monday' }).selectOption(mondayWeeksAgo(1));
    await requested;
    await expect(journal.getByRole('status').filter({ hasText: 'Loading weekly summary' })).toBeVisible();
    await journal.getByRole('button', { name: '← Today', exact: true }).click();
    await journal.getByRole('button', { name: '+ Log set', exact: true }).click();
    await journal.getByRole('button', { name: new RegExp(exerciseName) }).click();
    const reps = journal.getByLabel('Reps', { exact: true });
    await reps.fill('7');
    const response = page.waitForResponse(request);
    allowResponse();
    await (await response).finished();
    await expect(reps).toHaveValue('7');
    await expect(journal.getByRole('heading', { name: 'Weekly summary', exact: true })).toHaveCount(0);
  } finally {
    allowResponse();
  }
}

async function verifyPartialTotals(journal: Locator) {
  const warning = 'Totals are partial because some vault records could not be read.';
  await expect(journal.getByRole('status').filter({ hasText: warning })).toBeVisible();
  await journal.getByRole('button', { name: '← Today', exact: true }).click();
  await expect(journal.getByRole('region', { name: 'This week', exact: true })).toContainText(warning);
}

test('renders weekly cardio zones offline in installed Obsidian', { tag: '@offline-chart' }, async ({ obsidian: { page, vault } }, info) => {
  const simulatePartialSync = await seedCardio(vault);
  const requested: string[] = [];
  await page.route(/^https?:/, async (route) => {
    requested.push(route.request().url());
    await route.abort();
  });
  await page.getByLabel('Open workout log', { exact: true }).click();
  const journal = page.locator('.rep-journal-modern');
  const card = await showWeekly(journal);
  await sizing(page, card);
  await card.screenshot({ path: info.outputPath('obsidian-weekly-cardio.png') });
  await verifyOtherWeeks(journal, card);
  await journal.getByRole('combobox', { name: 'Week starting Monday' }).selectOption(mondayWeeksAgo(0));
  await expect(card.getByText('Zone data for 1 of 2 cardio sessions')).toBeVisible();
  // A known path edited on disk must refresh the active Weekly screen.
  await simulatePartialSync();
  await expect(card.getByText('Zone data for 1 of 1 cardio sessions')).toBeVisible();
  await verifyPartialTotals(journal);
  expect(requested).toEqual([]);
});

test('loads the native weekly cardio chart through the standalone server at mobile width', async ({ obsidian: { page, vault } }, info) => {
  const simulatePartialSync = await seedCardio(vault);
  const { server, origin } = await startStandalone(vault, 0);
  try {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(origin, { timeout: 10_000 });
    const journal = page.locator('.rep-journal-modern');
    const wasm = page.waitForResponse((response) => new URL(response.url()).pathname === '/svgplot/line-engine.wasm');
    const card = await showWeekly(journal);
    expect((await wasm).status()).toBe(200);
    await sizing(page, card);
    const center = card.locator('.pie-center-total');
    const darkFill = await center.evaluate((node) => getComputedStyle(node).fill);
    await page.screenshot({ fullPage: true, style: 'html { scrollbar-width: none; }', path: info.outputPath('standalone-weekly-cardio-mobile-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => center.evaluate((node) => getComputedStyle(node).fill)).not.toBe(darkFill);
    await page.screenshot({ fullPage: true, style: 'html { scrollbar-width: none; }', path: info.outputPath('standalone-weekly-cardio-mobile-light.png') });
    await verifyOtherWeeks(journal, card);
    await verifyPendingNavigation(page, journal);
    await simulatePartialSync();
    await page.reload();
    await journal.getByRole('region', { name: 'This week', exact: true }).getByRole('button', { name: 'Weekly summary', exact: true }).click();
    await expect(card.getByText('Zone data for 1 of 1 cardio sessions')).toBeVisible();
    await verifyPartialTotals(journal);
    const invalid = await page.request.get(origin + '/api/weekly-cardio?week=2026-13-01');
    expect(invalid.status()).toBe(400);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => { if (error) reject(error); else resolve(); }));
  }
});
