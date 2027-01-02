import { expect } from '@playwright/test';
import { mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startStandalone } from '../../scripts/standalone-server.ts';
import { journalSettingsFile } from '../../src/journal-paths.ts';
import { createWorkout, localDate, makeId } from '../../src/model.ts';
import { exerciseId, exerciseName, test } from './obsidian.ts';
import { monthFile, readMonth, readSession } from './workout-files.ts';

declare global {
  interface Window {
    // Obsidian 1.15 dispatches terminal commands here after selecting the target vault.
    handleCli(args: string[]): Promise<string>;
  }
}

test('installs the bundled Garmin prompt from settings', async ({ obsidian: { page, vault } }) => {
  const button = page.locator('.clickable-icon:has(.lucide-settings)').filter({ visible: true });
  const [settings] = await Promise.all([page.context().waitForEvent('page'), button.click()]);
  await settings.getByText('Rep Journal', { exact: true }).click();
  await settings.getByRole('button', { name: 'Enable or repair' }).click();
  const source = await readFile(join(import.meta.dirname, '../../prompts/rep-journal-garmin/SKILL.md'), 'utf8');
  for (const dir of ['.agents', '.claude', '.opencode']) {
    const path = join(vault, dir, 'skills/rep-journal-garmin/SKILL.md');
    await expect.poll(async () => (await readFile(path, 'utf8').catch(() => '')).replace(/\r\n/g, '\n'))
      .toContain(source.replace(/\r\n/g, '\n'));
  }
});

test('renders plan Markdown and opens technique links relative to the plan note', async ({ obsidian: { page } }) => {
  const planFolder = 'Training';
  const source = [
    '# Technique session', '', '**Start slowly.**', '', '## Main', '', '- Pause between sets.',
    '', `### ${exerciseName}`, '',
    `See [[Rep Journal/Exercises/${exerciseName}|Exercise note]] and [[./Technique|Dead Bug technique and video]].`,
  ].join('\n');
  await page.evaluate(async ({ planFolder, source }) => {
    const { vault } = window.app;
    await vault.createFolder(planFolder);
    await vault.create('Technique.md', 'Other technique');
    await vault.create(`${planFolder}/Technique.md`, 'Local technique');
    await vault.create(`${planFolder}/Workout plan.md`, source);
  }, { planFolder, source });
  await page.getByLabel('Open workout log', { exact: true }).click();
  const journal = page.locator('.rep-journal-modern');
  await journal.getByRole('button', { name: 'Follow a plan' }).click();
  await journal.getByRole('button', { name: /Training\/Workout plan\.md/ }).click();
  await expect(journal.locator('strong').filter({ hasText: 'Start slowly.' })).toBeVisible();
  await expect(journal.getByRole('listitem').filter({ hasText: 'Pause between sets.' })).toBeVisible();
  await expect(journal.getByRole('link').filter({ hasText: 'Exercise note' })).toBeVisible();
  const technique = journal.getByRole('link').filter({ hasText: 'Dead Bug technique and video' });
  await expect(technique).toBeVisible();
  await journal.getByRole('button', { name: 'Start plan', exact: true }).click();
  await journal.getByRole('button', { name: `Start ${exerciseName}` }).click();
  await technique.click();
  await expect.poll(() => page.evaluate(() => window.app.workspace.getActiveFile()?.path)).toBe('Training/Technique.md');
});

test('keeps the active plan controls working after closing and reopening the journal', async ({ obsidian: { page } }) => {
  await page.evaluate(async ({ exerciseId, exerciseName }) => {
    const { vault } = window.app;
    const original = vault.getFileByPath(`Rep Journal/Exercises/${exerciseName}.md`);
    if (!original) throw new Error('Missing fixture exercise.');
    const row = (await vault.cachedRead(original))
      .replace(exerciseName, 'Fixture Row')
      .replace(exerciseId, '94a112a1-d823-4218-9864-269bf6baa894');
    await vault.create('Rep Journal/Exercises/Fixture Row.md', row);
    await vault.create('Training plan.md', [
      '# Upper body', '', 'Keep the first set comfortable.', '', '## Warm-up', '', 'Start easy.',
      '', '## Working sets', 'Mode: superset', '', `### ${exerciseName}`, '', 'Pause at the bottom.',
      '', '### Fixture Row', '', 'Keep your back still.',
    ].join('\n'));
  }, { exerciseId, exerciseName });

  const ribbon = page.getByLabel('Open workout log', { exact: true });
  const journal = page.locator('.rep-journal-modern');
  const viewPlan = journal.getByRole('button', { name: 'View plan', exact: true });
  const plan = journal.getByRole('heading', { name: 'Upper body', exact: true });
  const next = journal.getByRole('button', { name: 'Next section', exact: true });
  const previous = journal.getByRole('button', { name: 'Previous section', exact: true });
  await ribbon.click();
  await journal.getByRole('button', { name: 'Follow a plan', exact: true }).click();
  await journal.getByRole('button', { name: /Training plan\.md/ }).click();
  await expect(plan).toBeVisible();
  await expect(journal.getByText('Keep the first set comfortable.', { exact: true })).toBeVisible();
  await expect(journal.getByText('Superset', { exact: true })).toBeVisible();
  await journal.getByRole('button', { name: 'Start plan', exact: true }).click();
  await viewPlan.click();
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(next).toBeDisabled();
  await previous.click();
  await journal.getByRole('button', { name: 'Done with Warm-up', exact: true }).click();
  const section = journal.getByRole('heading', { name: 'Working sets', exact: true });
  await expect(section).toBeFocused();
  await expect(journal.locator('[aria-current="step"]')).toContainText('Working sets');
  const row = journal.getByRole('button', { name: 'Fixture Row', exact: true });
  await row.click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await journal.getByRole('button', { name: 'Start Fixture Row', exact: true }).click();
  await expect(journal.getByLabel('Weight (lb)', { exact: true })).toBeFocused();
  await journal.getByLabel('Weight (lb)', { exact: true }).fill('25');
  await journal.getByLabel('Reps', { exact: true }).fill('8');
  await journal.getByRole('button', { name: 'Log set', exact: true }).click();
  await expect(journal.getByRole('heading', { name: exerciseName, exact: true })).toBeVisible();
  await journal.getByRole('button', { name: '← Workout log', exact: true }).click();
  await viewPlan.click();
  await expect(journal.getByRole('button', { name: exerciseName, exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.evaluate(() => window.app.workspace.detachLeavesOfType('rep-journal-today'));
  await expect(journal).toHaveCount(0);
  await ribbon.click();
  await viewPlan.click();
  await expect(plan).toBeVisible();
  await journal.getByRole('button', { name: '← Workout log', exact: true }).click();
  await page.addStyleTag({ content: `
    .rep-journal-ui-compact.is-phone.is-floating-nav { --view-bottom-spacing: 54px; --navbar-bottom-offset: 14px; }
    .rep-journal-ui-compact .rep-journal-modern-content { width: 350px; height: 325px; flex: none; overflow-y: auto; }
    .rep-journal-ui-compact .log-groups { min-height: 500px; }
  ` });
  const clearance = await journal.evaluate((root) => {
    const host = root.closest('.rep-journal-modern-view')?.parentElement;
    const pane = root.closest<HTMLElement>('.rep-journal-modern-content');
    const log = root.querySelector<HTMLElement>('.log-groups');
    const notes = root.querySelector('.session-notes summary');
    const banner = root.querySelector('.log-screen > .plan-banner');
    if (!host || !pane || !log || !notes || !banner) throw new Error('Missing journal layout.');
    // Apply Obsidian mobile variables to the installed desktop host's pane.
    host.classList.add('rep-journal-ui-compact', 'is-phone', 'is-floating-nav');
    const toolbarTop = pane.getBoundingClientRect().bottom - 66;
    const offsets = () => [notes, ...banner.querySelectorAll('button')]
      .map((control) => toolbarTop - control.getBoundingClientRect().bottom);
    pane.scrollTop = Math.max(0, pane.scrollHeight - pane.clientHeight - 140);
    const stickyControls = offsets().slice(1);
    pane.scrollTop = pane.scrollHeight;
    const result = {
      scrollTop: pane.scrollTop,
      stickyControls,
      bottomControls: offsets(),
    };
    pane.scrollTop = 0;
    host.classList.remove('rep-journal-ui-compact', 'is-phone', 'is-floating-nav');
    return result;
  });
  expect(clearance.scrollTop).toBeGreaterThan(140);
  expect(clearance.stickyControls.length).toBeGreaterThan(0);
  for (const gap of [...clearance.stickyControls, ...clearance.bottomControls]) expect(gap).toBeGreaterThan(0);
  await viewPlan.click();
  await expect(plan).toHaveCount(1);
  await journal.getByRole('button', { name: 'Stop plan', exact: true }).click();
  await expect(viewPlan).toHaveCount(0);
});

test('shows the matching daily sets and celebrates exact-rep improvements in Obsidian', async ({ obsidian: { page, vault } }) => {
  const previousDay = '2026-11-25';
  const baseline = createWorkout(previousDay);
  baseline.sets.push({
    id: makeId(), exerciseId, exerciseName, reps: 15, warmup: false,
    load: { mode: 'weight', unit: 'lb', value: 15 },
  });
  const workoutFolder = join(vault, 'Rep Journal', 'Workouts', '2026');
  await mkdir(workoutFolder, { recursive: true });
  await writeFile(join(workoutFolder, previousDay + '.json'), JSON.stringify(baseline, null, 2));
  await page.clock.setFixedTime(new Date(2026, 10, 26, 12));
  await page.getByLabel('Open workout log', { exact: true }).click();
  const journal = page.locator('.rep-journal-modern');
  const chooseExercise = async () => {
    await journal.getByRole('button', { name: '+ Log set', exact: true }).click();
    await journal.getByRole('searchbox', { name: 'Search exercises' }).fill(exerciseName);
    await journal.getByRole('button', { name: exerciseName, exact: true }).click();
  };
  const logAnother = journal.getByRole('button', { name: `Log another set for ${exerciseName}` });
  const back = journal.getByRole('button', { name: '← Workout log', exact: true });
  const save = async (weight: string, reps: string) => {
    await journal.getByLabel('Weight (lb)', { exact: true }).fill(weight);
    await journal.getByLabel('Reps', { exact: true }).fill(reps);
    await journal.getByRole('button', { name: 'Log set', exact: true }).click();
    await expect(journal.locator('.session-reference').first().getByRole('listitem').last()).toContainText(`${weight} lb · ${reps} reps`);
    await expect(journal.getByLabel('Reps', { exact: true })).toBeFocused();
    await expect(journal.getByLabel('Reps', { exact: true })).toHaveValue('');
  };
  const toast = journal.locator('.record-toast');
  await expect(journal.getByText('No sets logged for this day.', { exact: true })).toBeVisible();
  await expect(journal.getByRole('button', { name: 'Follow a plan', exact: true })).toBeVisible();
  await chooseExercise();
  await expect(journal.getByRole('heading', { name: 'Today’s sets' })).toHaveCount(0);
  await expect(journal.locator('.last-session')).toContainText('15 lb · 15 reps');
  await save('10', '15');
  await expect(journal.getByRole('heading', { name: exerciseName, exact: true })).toBeVisible();
  await expect(toast).toBeEmpty();

  await expect(journal.locator('.session-reference h2')).toHaveText(['Today’s sets', 'Previous workout day']);
  await expect(journal.locator('.session-reference').first()).toContainText('10 lb · 15 reps');
  await expect(journal.getByLabel('Weight (lb)', { exact: true })).toHaveValue('10');
  const pane = page.locator('.rep-journal-modern-content');
  for (const width of [720, 350]) {
    const layout = await pane.evaluate((pane, width) => {
      const originalWidth = pane.style.width;
      pane.style.width = `${width}px`;
      const box = (selector: string) => {
        const element = pane.querySelector(selector);
        if (!element) throw new Error(`Missing entry control ${selector}`);
        return element.getBoundingClientRect();
      };
      try {
        const title = box('h1');
        const actions = box('.entry-header button');
        return {
          actionsBesideTitle: actions.left >= title.right && actions.top < title.bottom && actions.bottom > title.top,
          fieldsBelowHeader: box('.entry-fields').top >= box('.entry-header').bottom,
          historyBelowSubmit: box('.session-reference').top >= box('.entry-form [type="submit"]').bottom,
          horizontalOverflow: pane.scrollWidth - pane.clientWidth,
        };
      } finally {
        pane.style.width = originalWidth;
      }
    }, width);
    if (width === 720) expect(layout.actionsBesideTitle).toBe(true);
    expect(layout).toMatchObject({ fieldsBelowHeader: true, historyBelowSubmit: true, horizontalOverflow: 0 });
  }
  const baselineFile = monthFile(vault, previousDay);
  const original = await readFile(baselineFile, 'utf8');
  const revision = await stat(baselineFile);
  const replacement = original.replace(',weight,15,lb,', ',weight,25,lb,');
  expect(replacement).not.toBe(original);
  expect(replacement).toHaveLength(original.length);
  await writeFile(baselineFile, replacement);
  await utimes(baselineFile, revision.atime, revision.mtime);
  await save('20', '15');
  await expect(journal.locator('.session-reference').first().getByRole('listitem')).toHaveCount(2);
  await back.click();
  await expect(toast).toBeEmpty();
  await expect(journal.locator('.record-badge')).toHaveCount(0);
  await journal.getByRole('button', { name: `Edit set 2 for ${exerciseName}`, exact: true }).click();
  await journal.getByLabel('Weight (lb)', { exact: true }).fill('22');
  await journal.getByRole('button', { name: 'Save set', exact: true }).click();
  await expect(logAnother).toBeVisible();
  await expect(journal.locator('.record-badge')).toHaveCount(0);
  await journal.getByRole('button', { name: `View progress for ${exerciseName}` }).click();
  const history = journal.getByLabel('Exercise history');
  await expect(history).toContainText('15 reps · 22 lb');
  await expect(history.locator('.record-badge')).toHaveCount(0);
  await journal.getByRole('button', { name: 'Back to workout' }).click();
  await logAnother.click();
  await save('30', '15');
  await expect(toast).toHaveText(`New 15-rep PR! · ${exerciseName} · 30 lb`);
  const badge = journal.getByRole('img', { name: '15-rep PR', exact: true });
  await expect(badge).toHaveCount(1);
  await expect(journal.locator('.session-reference').first().getByRole('listitem').last()).toContainText('15-rep PR');
  await back.click();
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText('15-rep PR');
  await journal.getByRole('button', { name: `View progress for ${exerciseName}` }).click();
  await expect(history.getByRole('img', { name: '15-rep PR', exact: true })).toBeVisible();
});

test('opens Progress at the latest set owner for the selected day', async ({ obsidian: { page, vault } }) => {
  const historicalDate = '2001-01-02';
  const today = localDate();
  const folder = join(vault, 'Rep Journal', 'Workouts');
  for (const [date, hour, weight] of [[historicalDate, '09', 80], [historicalDate, '12', 100], [today, '09', 120]] as const) {
    const workout = createWorkout(date);
    workout.createdAt = `${date}T${hour}:00:00.000Z`;
    for (const [reps, value] of [[1, weight], [8, weight - (date === today ? 20 : 30)], [15, weight - 50]]) {
      workout.sets.push({ id: makeId(), exerciseId, exerciseName, reps, warmup: false, load: { mode: 'weight', value, unit: 'lb' } });
    }
    await mkdir(join(folder, date.slice(0, 4)), { recursive: true });
    await writeFile(join(folder, date.slice(0, 4), `${date}-${hour}.json`), JSON.stringify(workout));
  }

  await page.getByLabel('Open workout log', { exact: true }).click();
  const journal = page.locator('.rep-journal-modern');
  const labels = ['1-rep PR', '8-rep PR', '15-rep PR'];
  await journal.getByRole('button', { name: `Log another set for ${exerciseName}` }).click();
  await expect(journal.locator('.session-reference').first().locator('.record-badge')).toHaveText(labels);
  const previous = journal.locator('.last-session');
  await expect(previous.locator('.record-badge')).toHaveText(labels);
  await expect(previous.locator('li').filter({ has: page.locator('.record-badge') })).toHaveCount(3);
  await expect(previous.locator('li').nth(3)).toContainText('100 lb');
  await expect(previous.locator('li').nth(3)).toContainText('1-rep PR');
  await previous.getByRole('button', { name: 'Use last set' }).click();
  await expect(journal.getByLabel('Weight (lb)', { exact: true })).toHaveValue('50');
  await expect(journal.getByLabel('Reps', { exact: true })).toHaveValue('15');
  await expect(journal.locator('.record-toast')).toBeEmpty();
  await journal.getByRole('button', { name: '← Workout log' }).click();
  await journal.getByRole('button', { name: 'Previous workout day', exact: true }).click();
  const badges = journal.locator('.record-badge');
  await expect(badges).toHaveText(labels);
  for (const name of labels) await expect(journal.getByRole('img', { name, exact: true })).toBeVisible();

  await journal.getByRole('button', { name: `View progress for ${exerciseName}` }).click();
  const detail = journal.locator('.strength-chart-detail');
  const selectedMarker = journal.locator('.strength-chart-plot .line-marker.is-selected');
  const expanded = journal.getByRole('region', { name: 'Exercise history' }).locator('details[open]');
  await expect(journal.getByRole('button', { name: 'All time' })).toHaveAttribute('aria-pressed', 'true');
  await expect(detail).toContainText(`${historicalDate} · Session 2`);
  await expect(detail).toContainText('Lifted 100.0 lb');
  await expect(detail).not.toContainText('Epley');
  const chart = journal.locator('.strength-chart-plot');
  const band = chart.locator('.line-band');
  const edges = band.locator('path[stroke-dasharray]');
  await expect(chart.locator('.line-marker')).toHaveCount(3);
  await expect(edges).toHaveAttribute('d', /^M.*L.*M.*L/);
  await expect(edges).toHaveCSS('stroke-dasharray', '5px, 4px');
  await expect(edges).toHaveCSS('stroke', await chart.locator('.line-series').evaluate(el => getComputedStyle(el).stroke));
  const marker = chart.locator('.line-marker').last();
  await marker.click();
  await expect(marker).toHaveClass(/is-selected/);
  await expect(detail).toContainText('Epley 126.7 lb · Brzycki 124.1 lb');
  await journal.getByRole('button', { name: 'Previous estimated 1RM' }).click();
  await expect(detail).toContainText('Lifted 100.0 lb');
  await expect(selectedMarker).toHaveCount(1);
  await expect(expanded.locator('summary')).toContainText(`${historicalDate} · Session 2`);
  await expect(expanded.locator('.record-badge')).toHaveText(labels);
  for (const name of labels) await expect(expanded.getByRole('img', { name, exact: true })).toBeVisible();

  await journal.getByRole('button', { name: 'Back to workout' }).click();
  await expect(badges).toHaveText(labels);
  await journal.getByRole('button', { name: 'Menu', exact: true }).click();
  await journal.getByRole('button', { name: 'Progress', exact: true }).click();
  await expect(detail).toContainText(today);
  await expect(detail).toContainText('Estimated 1RM 125.4 lb');
  await expect(expanded.locator('summary')).toContainText(today);
  await expect(journal.getByRole('button', { name: 'Back to workout' })).toHaveCount(0);
});

test('logs sets hours apart on one day and navigates by date', async ({ obsidian: { page, vault } }) => {
  const day = '2026-11-26';
  const olderDay = '2026-11-25';
  const workout = createWorkout(olderDay);
  workout.sets.push({ id: makeId(), exerciseId, exerciseName, reps: 3, load: { mode: 'bodyweight' }, warmup: false });
  const folder = join(vault, 'Rep Journal', 'Workouts', '2026');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, olderDay + '.json'), JSON.stringify(workout));
  await page.clock.setFixedTime(new Date(2026, 10, 26, 8));
  await page.getByLabel('Open workout log', { exact: true }).click();
  const journal = page.locator('.rep-journal-modern');
  const button = (name: string) => journal.getByRole('button', { name, exact: true });
  const reps = journal.getByLabel('Reps', { exact: true });
  const rows = journal.locator('.log-groups .set-row');
  const logSet = async (count: string) => {
    await journal.getByLabel('Weight (lb)', { exact: true }).fill('25');
    await reps.fill(count);
    await button('Log set').click();
    await expect(reps).toHaveValue('');
  };
  await expect(button('Follow a plan')).toBeVisible();
  await button('+ Log set').click();
  await button(exerciseName).click();
  await expect(journal.getByRole('heading', { name: 'Previous workout day', exact: true })).toBeVisible();
  await logSet('8');
  await page.clock.setFixedTime(new Date(2026, 10, 26, 20));
  await logSet('9');
  await expect(journal.getByRole('heading', { name: 'Today’s sets', exact: true })).toBeVisible();
  await button('← Workout log').click();
  await expect(rows).toHaveCount(2);
  expect((await readMonth(vault, day)).filter(file => file.workout.date === day)).toHaveLength(1);
  await expect(journal.getByRole('combobox')).toHaveCount(0);

  await button('Previous workout day').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('3 reps');
  await button(`Log another set for ${exerciseName}`).click();
  await expect(journal.getByRole('heading', { name: 'Sets on this day', exact: true })).toBeVisible();
  await button('← Workout log').click();
  await button('Next workout day').click();
  await expect(rows).toHaveCount(2);

  await button('Calendar').click();
  await journal.getByLabel('Workout date', { exact: true }).fill(olderDay);
  await button('Go to date').click();
  await expect(rows).toHaveCount(1);
  await button('Calendar').click();
  const today = journal.locator('.calendar-day[aria-current="date"]');
  await expect(today).toHaveAttribute('aria-pressed', 'false');
  await expect(journal.locator('.calendar-day[aria-pressed="true"]')).toHaveText('25');
  await today.click();
  await expect(rows).toHaveCount(2);
  await expect(journal.locator('.calendar-day')).toHaveCount(0);
});

test('migrates multiple sessions on one day and edits each without changing its backup', async ({ obsidian: { page, vault } }) => {
  const date = '2001-01-02';
  const folder = join(vault, 'Rep Journal', 'Workouts', '2001');
  await mkdir(folder, { recursive: true });
  const names = [`${date}.json`, `${date}-2.json`];
  const owners = [createWorkout(date), createWorkout(date)];
  for (const [index, workout] of owners.entries()) {
    workout.createdAt = `${date}T${index === 0 ? '08' : '20'}:00:00.000Z`;
    workout.notes = `Original note ${index + 1}`;
    workout.sets.push({
      id: makeId(), exerciseId, exerciseName, reps: index + 4, warmup: false,
      load: { mode: 'weight', unit: 'lb', value: (index + 1) * 25 },
    });
    await writeFile(join(folder, names[index]), JSON.stringify(workout));
  }

  const open = () => page.getByLabel('Open workout log', { exact: true }).click();
  await open();
  const journal = page.locator('.rep-journal-modern');
  const button = (name: string) => journal.getByRole('button', { name, exact: true });
  const setRows = journal.locator('.log-groups .set-row');
  const goToDay = async () => {
    await button('Calendar').click();
    await journal.getByLabel('Workout date', { exact: true }).fill(date);
    await button('Go to date').click();
  };
  await goToDay();
  await expect(setRows).toHaveCount(2);
  await expect(journal.getByRole('heading', { name: exerciseName, exact: true })).toHaveCount(1);
  await button(`Edit set 2 for ${exerciseName}`).click();
  await journal.getByLabel('Reps', { exact: true }).fill('7');
  await button('Save set').click();
  await expect(setRows.nth(1)).toContainText('7 reps');

  for (const index of [0, 1]) {
    const note = journal.locator('.session-notes').filter({
      has: page.getByText(`Workout note ${index + 1}`, { exact: true }),
    });
    const field = note.getByLabel('Notes', { exact: true });
    if (!(await field.isVisible())) await note.locator('summary').click();
    await expect(field).toHaveValue(owners[index].notes);
    await field.fill(`Revised note ${index + 1}`);
    const saveNote = note.getByRole('button', { name: 'Save notes', exact: true });
    await saveNote.click();
    await expect(async () => {
      const workout = await readSession(vault, date, '2001/' + names[index]);
      expect(workout.notes).toBe(`Revised note ${index + 1}`);
    }).toPass({ timeout: 10_000 });
    await expect(saveNote).toBeDisabled();
  }
  expect(await readMonth(vault, date)).toHaveLength(2);
  for (const [index, name] of names.entries()) {
    const backup = join(vault, 'Rep Journal/Workouts-legacy-v1/2001', name);
    expect(await readFile(backup, 'utf8')).toBe(JSON.stringify(owners[index]));
    await expect(readFile(join(folder, name))).rejects.toMatchObject({ code: 'ENOENT' });
    const workout = await readSession(vault, date, '2001/' + name);
    expect(workout).toMatchObject({
      id: owners[index].id, notes: `Revised note ${index + 1}`,
      sets: [{ id: owners[index].sets[0].id, reps: index === 0 ? 4 : 7 }],
    });
  }

  await page.reload();
  await open();
  await goToDay();
  await expect(setRows).toHaveCount(2);
  await expect(setRows.first()).toContainText('4 reps');
  await expect(setRows.last()).toContainText('7 reps');
  for (const index of [0, 1]) {
    await expect(journal.getByLabel('Notes', { exact: true }).nth(index)).toHaveValue(`Revised note ${index + 1}`);
  }
});

test('shows a completed set when Today is reopened during its save', async ({ obsidian: { page } }) => {
  const ribbon = page.getByLabel('Open workout log', { exact: true });
  const journal = page.locator('.rep-journal-modern');
  await ribbon.click();
  await journal.getByRole('button', { name: '+ Log set', exact: true }).click();
  await journal.getByRole('button', { name: exerciseName, exact: true }).click();
  await journal.getByLabel('Weight (lb)', { exact: true }).fill('135');
  await journal.getByLabel('Reps', { exact: true }).fill('5');
  await page.evaluate(() => {
    const fs = window.process.getBuiltinModule('node:fs/promises');
    // The first month is created exclusively through a sibling hard link.
    const link = fs.link.bind(fs);
    fs.link = async (from, to) => {
      await link(from, to);
      if (/\d{4}-\d{2}\.csv$/.test(String(to))) {
        document.body.dataset.setSave = 'waiting';
        await new Promise<void>((resolve) => window.addEventListener('resume-set-save', () => resolve(), { once: true }));
      }
    };
  });
  await journal.getByRole('button', { name: 'Log set', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-set-save', 'waiting');
  await ribbon.click();
  await page.evaluate(() => window.dispatchEvent(new Event('resume-set-save')));
  await expect(journal.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(journal.locator('.log-groups .set-row')).toHaveCount(1);
  await expect(journal.getByText('5 reps', { exact: true })).toBeVisible();
});

test('fills the pane and insets the header controls and workout content', async ({ obsidian: { page } }) => {
  await page.getByLabel('Open workout log', { exact: true }).click();
  const pane = page.locator('.rep-journal-modern-content');
  await expect(pane.locator('.session-header')).toBeVisible();

  for (const width of [960, 350]) {
    const layout = await pane.evaluate((viewContent, width) => {
      viewContent.style.width = `${width}px`;
      const paneBox = viewContent.getBoundingClientRect();
      const gap = (selector: string) => {
        const element = viewContent.querySelector(selector);
        if (!element) throw new Error(`Missing journal layout element ${selector}`);
        const box = element.getBoundingClientRect();
        return [box.left - paneBox.left, paneBox.right - box.right];
      };
      const masthead = viewContent.querySelector('.masthead');
      const session = viewContent.querySelector('.session-header');
      if (!masthead || !session) throw new Error('Missing journal headers');
      return {
        width: paneBox.width,
        outerGaps: ['.masthead', '.rj-workspace'].map(gap),
        headerInsets: [gap('.wordmark')[0], gap('.masthead nav')[1]],
        contentInsets: gap('.session-header'),
        top: masthead.getBoundingClientRect().top - paneBox.top,
        headerGap: session.getBoundingClientRect().top - masthead.getBoundingClientRect().bottom,
        overflow: viewContent.scrollWidth - viewContent.clientWidth,
      };
    }, width);
    expect(layout).toMatchObject({ width, outerGaps: [[0, 0], [0, 0]], top: 0, overflow: 0 });
    expect(layout.headerInsets).toEqual(layout.contentInsets);
    for (const inset of [...layout.contentInsets, layout.headerGap]) {
      expect(inset).toBeGreaterThanOrEqual(10);
      expect(inset).toBeLessThanOrEqual(24);
    }
  }
});

test('starts the phone journal at the top of the leaf with room for the safe area', async ({ obsidian: { page } }) => {
  await page.getByLabel('Open workout log', { exact: true }).click();
  const leaf = page.locator('.rep-journal-modern-view');
  await expect(leaf.locator('.masthead')).toBeVisible();
  await leaf.evaluate((view) => {
    view.setCssProps({ width: '380px' });
    view.closest('.workspace-tabs')?.classList.add('mod-visible');
  });
  for (const mode of ['is-floating-nav', 'auto-full-screen']) {
    for (const inset of [0, 24]) {
      const layout = await leaf.evaluate((view, { mode, inset }) => {
        const host = view.closest<HTMLElement>('.workspace');
        if (!host) throw new Error('Missing Obsidian workspace');
        host.classList.remove('is-floating-nav', 'auto-full-screen');
        host.classList.add('is-mobile', 'is-phone', mode);
        host.setCssProps({ '--safe-area-inset-top': `${inset}px`, '--view-header-height': '44px' });
        const header = view.querySelector('.masthead');
        const button = header?.querySelector('button');
        if (!header || !button) throw new Error('Missing journal toolbar');
        return {
          width: header.getBoundingClientRect().width,
          gap: header.getBoundingClientRect().top - view.getBoundingClientRect().top,
          padding: button.getBoundingClientRect().top - header.getBoundingClientRect().top,
        };
      }, { mode, inset });
      expect(layout.width).toBe(380);
      expect(layout.gap).toBe(0);
      expect(layout.padding).toBeGreaterThanOrEqual(inset);
      expect(layout.padding).toBeLessThanOrEqual(Math.max(12, inset));
    }
  }
});

test('logs, charts, and restores a weighted set offline', { tag: '@offline-chart' }, async ({ obsidian: { page, vault } }) => {
  const requests: string[] = [];
  await page.context().route(/^https?:\/\//, async (route) => {
    requests.push(route.request().url());
    await route.abort('internetdisconnected');
  });
  await page.reload();
  const ribbon = page.getByLabel('Open workout log', { exact: true });
  const journal = page.locator('.rep-journal-modern');
  await expect(ribbon).toBeVisible();
  // Catch relative or non-HTTP fetches too, even if the loader recovers from a failure.
  await page.evaluate(() => {
    document.documentElement.dataset.chartFetchCount = '0';
    window.fetch = () => {
      const data = document.documentElement.dataset;
      data.chartFetchCount = String(Number(data.chartFetchCount) + 1);
      return Promise.reject(new Error('Offline chart test blocked fetch'));
    };
  });
  await ribbon.click();
  await expect(journal.getByText('No sets logged for this day.', { exact: true })).toBeVisible();
  await journal.getByRole('button', { name: '+ Log set', exact: true }).click();
  const search = journal.getByRole('searchbox', { name: 'Search exercises' });
  await expect(search).toBeFocused();
  await page.keyboard.type('Bench');
  await expect(search).toHaveValue('Bench');
  await journal.getByRole('button', { name: exerciseName, exact: true }).click();
  await journal.getByRole('button', { name: 'Change exercise' }).click();
  await expect(search).toBeFocused();
  await page.keyboard.type(exerciseName);
  await expect(search).toHaveValue(exerciseName);
  await journal.getByRole('button', { name: exerciseName, exact: true }).click();
  const addWeight = journal.getByRole('button', { name: 'Add 45 lb', exact: true });
  await addWeight.click();
  await expect(journal.getByLabel('Weight (lb)', { exact: true })).toHaveValue('45');
  await addWeight.click();
  await addWeight.click();
  await expect(journal.getByLabel('Weight (lb)', { exact: true })).toHaveValue('135');
  await journal.getByLabel('Reps', { exact: true }).fill('5');
  await journal.getByRole('button', { name: 'Log set', exact: true }).click();
  await expect(journal.getByRole('heading', { name: 'Today’s sets' })).toBeVisible();
  await journal.getByRole('button', { name: '← Workout log', exact: true }).click();

  const editSet = journal.getByRole('button', { name: `Edit set 1 for ${exerciseName}`, exact: true });
  await expect(editSet).toBeVisible();
  const workouts = join(vault, 'Rep Journal', 'Workouts');
  const day = localDate();
  expect((await readdir(workouts)).sort()).toEqual(['.history', day.slice(0, 7) + '.csv', 'format.rj']);
  const workout = await readSession(vault, day);
  expect(workout.date).toBe(day);
  expect(workout.sets).toHaveLength(1);
  expect(workout.sets[0]).toMatchObject({
    exerciseId, exerciseName, load: { mode: 'weight', value: 135, unit: 'lb' }, reps: 5,
  });

  await journal.getByRole('button', { name: `View progress for ${exerciseName}`, exact: true }).click();
  await journal.getByRole('button', { name: '1 week', exact: true }).click();
  await expect(journal.locator('.strength-chart-plot svg use.line-marker')).toHaveCount(1);
  const ticks = await journal.locator('.strength-chart-plot .y-tick').allTextContents();
  expect(ticks.length).toBeGreaterThan(1);
  expect(new Set(ticks.map(Number)).size).toBe(ticks.length);
  const detail = journal.locator('.strength-chart-detail');
  await expect(detail).toContainText('Estimated 1RM 154.7 lb');
  await expect(detail).toContainText('Epley 157.5 lb · Brzycki 151.9 lb');
  await expect(detail).toContainText('Logged set · 5 reps · 135 lb');
  const volumeMetric = journal.getByRole('combobox', { name: 'Weekly volume metric' });
  const weeklyBars = journal.locator('.weekly-volume-plot .bar');
  await expect(volumeMetric).toHaveValue('comparison');
  const weekly = journal.getByRole('region', { name: 'Weekly volume', exact: true });
  const comparison = weekly.getByRole('group', { name: 'Weekly reps and total weight lifted in lb' });
  await expect(comparison.locator('.bar-left')).toHaveCount(1);
  await expect(comparison.locator('.bar-right')).toHaveCount(1);
  await expect(comparison.getByRole('button', { pressed: true })).toHaveAccessibleName(/5 reps.*675 lb/);
  await expect(comparison.getByRole('button')).toHaveCount(1);
  await expect(comparison.locator('.axis-left .value-axis-title')).toHaveText('Reps');
  await expect(comparison.locator('.axis-right .value-axis-title')).toHaveText('Total weight lifted (lb)');
  await expect(comparison.locator('style')).toHaveCount(0);
  await expect(weekly.locator('.weekly-volume-reps')).toHaveText('5 reps');
  await expect(weekly.locator('.weekly-volume-weight')).toHaveText('675 lb total weight lifted');
  await volumeMetric.selectOption('sets');
  await expect(weeklyBars).toHaveCount(1);
  await expect(weeklyBars.locator('title')).toHaveText(/: 1$/);
  await volumeMetric.selectOption('reps');
  await expect(weeklyBars.locator('title')).toHaveText(/: 5$/);
  await volumeMetric.selectOption('weight');
  await expect(weeklyBars.locator('title')).toHaveText(/: 675 lb$/);
  const report: unknown = JSON.parse(await page.evaluate(async ({ exerciseName, date }) =>
    window.handleCli(['rep-journal:progress', `exercise=${exerciseName}`, `since=${date}`, 'format=json']),
  { exerciseName, date: workout.date }));
  expect(report).toMatchObject({
    exercise: { id: exerciseId, name: exerciseName }, unit: 'lb', issues: [],
    sessions: [{ id: workout.id, sets: workout.sets, estimatedMax: { value: 154.6875, setIndex: 0 }, personalRecordIndices: [] }],
  });
  await expect(page.locator('html')).toHaveAttribute('data-chart-fetch-count', '0');
  expect(requests).toEqual([]);
  await journal.getByRole('button', { name: 'Back to workout', exact: true }).click();
  await expect(editSet).toBeVisible();
  await journal.getByRole('button', { name: `View progress for ${exerciseName}`, exact: true }).click();
  await expect(volumeMetric).toHaveValue('weight');
  await expect(weeklyBars.locator('title')).toHaveText(/: 675 lb$/);

  await page.reload();
  await ribbon.click();
  await editSet.click();
  await expect(journal.getByRole('heading', { name: 'Edit set', exact: true })).toBeVisible();
  await expect(journal.getByLabel('Weight (lb)', { exact: true })).toHaveValue('135');
  await expect(journal.getByLabel('Reps', { exact: true })).toHaveValue('5');

  await page.context().unroute(/^https?:\/\//);
  const { server, origin } = await startStandalone(vault, 0);
  try {
    await page.goto(origin);
    await page.getByRole('button', { name: `View progress for ${exerciseName}`, exact: true }).click();
    const plot = journal.locator('.strength-chart-plot');
    await expect(plot.locator('.line-marker')).toHaveCount(1);
    await expect(plot.locator('style')).toHaveCount(0);
    const fill = plot.locator('.line-band path[fill-opacity]');
    const edge = plot.locator('.line-band path[stroke-dasharray]');
    const accent = await plot.locator('.line-series').evaluate(el => getComputedStyle(el).stroke);
    await expect(fill).toHaveCSS('fill', accent);
    await expect(fill).toHaveCSS('fill-opacity', '0.18');
    await expect(edge).toHaveCSS('stroke', accent);
    await expect(edge).toHaveCSS('stroke-dasharray', '5px, 4px');
    await expect(detail).toContainText('Epley 157.5 lb · Brzycki 151.9 lb');
    await volumeMetric.selectOption('weight');
    await expect(weeklyBars.locator('title')).toHaveText(/: 675 lb$/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => {
      if (error) reject(error);
      else resolve();
    }));
  }
});

test('switches the open workout log to the configured folder and restores it on reload', async ({ obsidian: { page, vault } }) => {
  const ribbon = page.getByLabel('Open workout log', { exact: true });
  const journal = page.locator('.rep-journal-modern');
  const customRoot = 'Training/Journal';
  const customExercise = 'Fixture Cable Press';
  await writeFile(join(vault, journalSettingsFile), JSON.stringify({ fixtureProperty: 'keep' }));
  await page.evaluate(async ({ customRoot, customExercise, exerciseName }) => {
    const { vault } = window.app;
    const original = vault.getFileByPath(`Rep Journal/Exercises/${exerciseName}.md`);
    if (!original) throw new Error('Missing fixture exercise.');
    await vault.createFolder(`${customRoot}/Exercises`);
    await vault.create(`${customRoot}/Exercises/${customExercise}.md`, (await vault.cachedRead(original)).replace(exerciseName, customExercise));
  }, { customRoot, customExercise, exerciseName });

  await ribbon.click();
  await journal.getByRole('button', { name: 'Exercises', exact: true }).click();
  await expect(journal.getByRole('button', { name: exerciseName, exact: true })).toBeVisible();
  const settingsButton = page.locator('.clickable-icon:has(.lucide-settings)').filter({ visible: true });
  await expect(settingsButton).toBeVisible();
  const [settings] = await Promise.all([page.context().waitForEvent('page', { timeout: 10_000 }), settingsButton.click()]);
  const settingTab = settings.getByText('Rep Journal', { exact: true });
  await expect(settingTab).toBeVisible();
  await settingTab.click();
  await expect(settings.getByRole('textbox', { name: 'Journal folder' })).toHaveValue('Rep Journal');
  await settings.getByRole('textbox', { name: 'Journal folder' }).fill(customRoot);
  await settings.getByRole('button', { name: 'Save folder' }).click();
  await expect.poll(async () => {
    const config: unknown = JSON.parse(await readFile(join(vault, journalSettingsFile), 'utf8'));
    return config;
  }).toEqual({
    fixtureProperty: 'keep', journalFolder: customRoot,
  });
  await expect(settings.getByRole('button', { name: 'Save folder' })).toBeEnabled();
  expect((await readdir(vault)).filter((name) => name.startsWith(journalSettingsFile))).toEqual([journalSettingsFile]);
  await settings.close();
  await journal.getByRole('button', { name: 'Exercises', exact: true }).click();
  await expect(journal.getByRole('button', { name: customExercise, exact: true })).toBeVisible();
  await expect(journal.getByRole('button', { name: exerciseName, exact: true })).toHaveCount(0);

  await page.reload();
  await ribbon.click();
  await journal.getByRole('button', { name: 'Exercises', exact: true }).click();
  await expect(journal.getByRole('button', { name: customExercise, exact: true })).toBeVisible();
});

test('refreshes exercise notes in place and preserves the exercise editor', async ({ obsidian: { page } }) => {
  const journal = page.locator('.rep-journal-modern');
  await page.getByLabel('Open workout log', { exact: true }).click();
  await journal.getByRole('button', { name: 'Exercises', exact: true }).click();
  const search = journal.getByRole('searchbox', { name: 'Search exercises' });
  await search.fill('Fixture');

  const originalPath = `Rep Journal/Exercises/${exerciseName}.md`;
  const addedPath = 'Rep Journal/Exercises/Fixture Row.md';
  const addedName = 'Fixture Row';
  const changedName = 'Fixture Cable Row';
  const added = journal.getByRole('button', { name: addedName, exact: true });
  await page.evaluate(async ({ originalPath, addedPath, addedName, exerciseId, exerciseName }) => {
    const { vault } = window.app;
    const original = vault.getFileByPath(originalPath);
    if (!original) throw new Error('Missing fixture exercise.');
    const markdown = await vault.cachedRead(original);
    await vault.create(addedPath, markdown.replace(exerciseName, addedName).replace(exerciseId, 'cb1c8fa0-b62c-4d12-b1b4-896454cafd80'));
  }, { originalPath, addedPath, addedName, exerciseId, exerciseName });
  await expect(added).toBeVisible();
  await expect(search).toHaveValue('Fixture');
  await expect(search).toBeFocused();

  await journal.getByRole('button', { name: exerciseName, exact: true }).click();
  const name = journal.getByRole('textbox', { name: 'Display name' });
  await name.fill('Unsaved exercise draft');
  await page.evaluate(async ({ addedPath, addedName, changedName }) => {
    const { vault } = window.app;
    const file = vault.getFileByPath(addedPath);
    if (!file) throw new Error('Missing added exercise.');
    await vault.process(file, (markdown) => markdown.replace(addedName, changedName));
  }, { addedPath, addedName, changedName });
  await expect(name).toHaveValue('Unsaved exercise draft');
  await expect(name).toBeFocused();
  await journal.getByRole('button', { name: '← Exercises', exact: true }).click();
  const changed = journal.getByRole('button', { name: changedName, exact: true });
  await expect(changed).toBeVisible();
  await expect(search).toHaveValue('Fixture');

  await page.evaluate(async (addedPath) => {
    const file = window.app.vault.getFileByPath(addedPath);
    if (!file) throw new Error('Missing added exercise.');
    await window.app.fileManager.renameFile(file, 'Moved Fixture Row.md');
  }, addedPath);
  await expect(changed).toHaveCount(0);
  await page.evaluate(async (addedPath) => {
    const file = window.app.vault.getFileByPath('Moved Fixture Row.md');
    if (!file) throw new Error('Missing moved exercise.');
    await window.app.fileManager.renameFile(file, addedPath);
  }, addedPath);
  await expect(changed).toBeVisible();
  await page.evaluate(async (addedPath) => {
    const file = window.app.vault.getFileByPath(addedPath);
    if (!file) throw new Error('Missing restored exercise.');
    await window.app.fileManager.trashFile(file);
  }, addedPath);
  await expect(changed).toHaveCount(0);
});
