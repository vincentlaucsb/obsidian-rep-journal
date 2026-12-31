import { expect } from '@playwright/test';
import { test } from './obsidian.ts';

test('Workout opens Today in the empty tab and reuses an existing journal', async ({ obsidian: { page } }) => {
  const workout = page.locator('.empty-state-action-list').getByRole('button', { name: 'Workout', exact: true });
  const log = page.locator('.rep-journal-modern').getByRole('button', { name: '+ Log set', exact: true });
  const tabs = page.locator('.mod-root .workspace-tab-header');
  await expect(workout).toBeVisible();
  const initial = await tabs.count();
  await workout.press('Enter');
  await expect(log).toBeVisible();
  await expect(tabs).toHaveCount(initial);

  await page.keyboard.press('Control+t');
  await workout.click();
  await expect(log).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.app.workspace.getLeavesOfType('rep-journal-today').length)).toBe(1);
});

test('the new tab shortcut can be hidden across reloads and restored immediately', async ({ obsidian: { page } }) => {
  const workout = page.getByRole('button', { name: 'Workout', exact: true });
  const toggleShortcut = async () => {
    const button = page.locator('.clickable-icon:has(.lucide-settings)').filter({ visible: true });
    const [settings] = await Promise.all([page.context().waitForEvent('page'), button.click()]);
    await settings.getByText('Rep Journal', { exact: true }).click();
    await settings.locator('.setting-item').filter({ hasText: 'Workout button on new tabs' }).locator('.checkbox-container').click();
    await settings.close();
  };
  await expect(workout).toBeVisible();
  await toggleShortcut();
  await expect(workout).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel('Open workout log', { exact: true })).toBeVisible();
  await expect(page.locator('.empty-state-action-list')).toBeVisible();
  await expect(workout).toHaveCount(0);
  await toggleShortcut();
  await expect(workout).toBeVisible();
});
