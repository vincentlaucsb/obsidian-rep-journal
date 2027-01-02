import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { parseWorkoutPlan } from '../../src/workout-plan.ts';
import { starterExercises } from '../../src/catalog.ts';
import { published } from '../../scripts/site-paths.ts';

test('copy a prompt, preview a published example, download, save and start', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('ai/?source=smoke');
  await page.getByRole('button', { name: 'Copy prompt' }).first().click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain(published + 'authoring/README.md');
  expect(prompt).toContain(published + 'authoring/examples/Press.md');
  const sample = await (await page.request.get('authoring/examples/Press.md')).text();
  await page.getByText('Try a plan in the demo', { exact: false }).click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.getByLabel('Plan Markdown').fill(sample);
  await expect(page.locator('#preview')).toContainText('135 lb');
  await expect(page.locator('#preview')).toContainText('Superset');
  const download = page.waitForEvent('download');
  await page.getByText('Download Markdown').click();
  const markdown = await readFile(await (await download).path(), 'utf8');
  expect(markdown).toBe(sample.replace(/\r\n/g, '\n'));
  expect(parseWorkoutPlan(markdown, starterExercises([])).plan?.sections[1].superset).toBe(true);
  await button('Save to demo').click();
  await button('Start plan').click();
  await expect(page.locator('[data-plan-path]')).toContainText('Bench Press');
  await page.reload();
  await expect(page.locator('[data-plan-path]')).toContainText('Bench Press');
  await button('Try a plan').click();
  await button('Use sample').click();
  await expect(page.locator('#try [role=status]')).toContainText('Press and pull (2).md');
  await button('Save to demo').click();
  await button('Close').click();
  await expect(page.locator('[data-plan-path]')).toHaveCount(1);
});

test('invalid files, untrusted notes and cancel never mutate the demo', async ({ page }) => {
  await page.goto('demo/#try-plan');
  const snapshot = () => page.evaluate(() => JSON.stringify(window.localStorage));
  const before = await snapshot();
  await page.getByLabel('Choose Markdown file').setInputFiles('authoring/examples/Broken.md');
  await expect(page.locator('#try [role=status]')).toContainText('Mystery Machine');
  await expect(page.getByText('Save to demo')).toBeDisabled();
  await page.getByLabel('Plan Markdown').fill('## Pair\nMode: superset\n### Bench Press');
  await expect(page.locator('#try [role=status]')).toContainText('at least two');
  await page.getByLabel('Plan Markdown').fill('## Safe\n### Bench Press\n<img src="https://example.org/no">');
  await expect(page.locator('#preview')).toContainText('<img');
  await expect(page.locator('#preview img')).toHaveCount(0);
  await page.getByText('Cancel', { exact: true }).click();
  expect(await snapshot()).toEqual(before);
});

