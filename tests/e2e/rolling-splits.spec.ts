import { expect, type Page, type Route } from '@playwright/test';
import { readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mock } from 'node:test';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { exerciseName, test } from './obsidian.ts';

const friday = new Date(2026, 10, 27, 12);
const saturday = new Date(2026, 10, 28, 12);
const tuesday = new Date(2026, 11, 1, 12);

async function openPlans(page: Page) {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Plans', exact: true }).click();
}

test('carries a completed split from Obsidian through rest and missed days in standalone', async ({ obsidian: { page, vault } }) => {
  await page.clock.setFixedTime(new Date(2026, 10, 26, 12));
  await page.evaluate(async (exercise) => {
    const { vault } = window.app;
    await vault.createFolder('Rep Journal/Splits');
    const work = `\n\n## Work\n### ${exercise}\n5 reps\n`;
    await vault.create('Push.md', '# Push' + work);
    await vault.create('Rep Journal/Splits/Legs.md', '# Legs' + work);
    await vault.create('Rep Journal/Splits/Strength.md', '# Strength\n\n1. [[Push]]\n2. [[Legs]]\n3. Rest:optional easy cardio\n');
  }, exerciseName);
  await page.getByLabel('Open workout log', { exact: true }).click();
  await openPlans(page);
  await expect(page.getByRole('button', { name: /Legs.*Splits\/Legs\.md/ })).toBeVisible();
  await page.getByRole('button', { name: /Activate/ }).click();
  await expect(page.getByRole('button', { name: 'Reset split' })).toBeVisible();
  await page.getByRole('button', { name: '← Workout log' }).click();
  await expect(page.getByText('Up next · Push', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Skip/ }).click();
  await expect(page.getByText('Up next · Legs', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Legs', exact: true })).toBeVisible();
  await page.clock.setFixedTime(friday);
  await page.reload();
  await page.getByLabel('Open workout log', { exact: true }).click();
  const card = page.getByRole('complementary', { name: 'Training split' });
  await card.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByLabel('Weight (lb)', { exact: true }).fill('135');
  await page.getByLabel('Reps', { exact: true }).fill('5');
  await page.getByRole('button', { name: 'Log set', exact: true }).click();
  await expect(page.locator('.entry-form [role="status"]')).toBeVisible();
  const recorded = await readFile(join(vault, 'Rep Journal/Workouts/2026/2026-11-27-day.json'), 'utf8');
  expect(JSON.parse(recorded)).toMatchObject({ date: '2026-11-27', sets: [{ reps: 5 }] });
  await page.getByRole('button', { name: '← Workout log' }).click();
  await card.getByRole('button', { name: 'View plan' }).click();
  await page.getByRole('button', { name: 'Done with Work', exact: true }).click();
  await expect(page.getByText('Legs complete', { exact: true })).toBeVisible();

  // A sync client can replace a note without changing its length or modification time.
  const path = join(vault, 'Rep Journal/Splits/Strength.md');
  const before = await stat(path);
  const markdown = await readFile(path, 'utf8');
  await writeFile(path, markdown.replace('Rest:optional easy cardio', 'Rest-Optional easy cardio'));
  await utimes(path, before.atime, before.mtime);
  await openPlans(page);
  await expect(page.getByRole('region', { name: 'Training splits' })).toContainText('Optional easy cardio');

  const { server, origin } = await startStandalone(vault, 0);
  // The standalone server supplies the journal date. Reopen on a later local
  // date with independent browser storage to exercise the shared vault state.
  mock.timers.enable({ apis: ['Date'], now: saturday });
  try {
    await page.clock.setFixedTime(saturday);
    await page.goto(origin);
    await expect(page.getByText('Rest day', { exact: true })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Training split' })).toContainText('Optional easy cardio');
    mock.timers.setTime(tuesday.getTime());
    await page.clock.setFixedTime(tuesday);
    await page.reload();
    await expect(page.getByText('Up next · Push', { exact: true })).toBeVisible();
  } finally {
    mock.timers.reset();
    await new Promise<void>((resolve, reject) => server.close((error) => {
      if (error) reject(error);
      else resolve();
    }));
  }
});

test('builds a split with a repeated plan and can skip or reset during rest', async ({ obsidian: { page, vault } }) => {
  await writeFile(join(vault, 'Upper.md'), `# Upper\n\n## Work\n### ${exerciseName}\n5 reps\n`);
  const { server, origin } = await startStandalone(vault, 0);
  try {
    await page.goto(origin);
    await openPlans(page);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Create split').click();
    await page.getByLabel('Split name', { exact: true }).fill('Upper rotation');
    await page.getByLabel('Workout plan', { exact: true }).selectOption({ label: 'Upper' });
    await button('Add plan').click();
    await button('Add rest day').click();
    await page.getByLabel('Rest day note for item 2').fill('Optional walk');
    await button('Add plan').click();
    // Edit the draft while the server is still creating the original note.
    let pendingSave!: (route: Route) => void;
    const intercepted = new Promise<Route>((resolve) => { pendingSave = resolve; });
    await page.route('**/api/splits', (route) => {
      if (route.request().method() === 'POST') pendingSave(route);
      else return route.continue();
    });
    await button('Save split').click();
    const route = await intercepted;
    await page.getByLabel('Split name').fill('Another rotation');
    const saved = page.waitForResponse((res) => res.url().endsWith('/api/splits') && res.request().method() === 'POST');
    await route.continue();
    await saved;
    await expect(page.getByLabel('Split name')).toHaveValue('Another rotation');
    await button('Cancel').click();
    await button('Activate Upper rotation').click();
    await expect(button('Reset split')).toBeVisible();
    await button('← Workout log').click();
    const split = page.getByRole('complementary', { name: 'Training split' });
    await expect(split).toContainText('Up next · Upper');
    const note = await readFile(join(vault, 'Rep Journal', 'Splits', 'Upper rotation.md'), 'utf8');
    expect(note).toMatch(/1\. \[\[Upper(?:\.md)?\]\]\r?\n2\. Rest\s*[-:]\s*Optional walk\r?\n3\. \[\[Upper(?:\.md)?\]\]/);
    await button('Skip').click();
    await expect(split).toContainText('Optional walk');
    await button('Skip Rest').click();
    await expect(split).toContainText('Up next · Upper');
    let resume!: () => void;
    const hold = new Promise<void>((resolve) => { resume = resolve; });
    await page.route('**/api/split-rotation', async (pending) => {
      await hold;
      await pending.continue();
    }, { times: 1 });
    await button('Skip').click();
    try {
      await expect(button('Skip')).toBeDisabled();
    } finally {
      resume();
    }
    await expect(button('Skip')).toBeEnabled();
    await expect(split).toContainText('Up next · Upper');
    await button('Skip').click();
    await expect(split).toContainText('Optional walk');
    await openPlans(page);
    await button('Reset split').click();
    await button('← Workout log').click();
    await expect(split).toContainText('Up next · Upper');
    await button('Skip').click();
    await expect(split).toContainText('Optional walk');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => {
      if (error) reject(error);
      else resolve();
    }));
  }
});
