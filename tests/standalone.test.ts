import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { stringify } from 'yaml';
import { toCsv, toJson } from '../src/exports.ts';
import { updateMonth } from '../src/repo/partitions.ts';
import { desktopMonthWriter, readImportVault } from '../scripts/import-vault.ts';
import { journalSettingsFile } from '../src/journal-paths.ts';
import { maxPlanBytes } from '../src/journal-workflow.ts';
import { changeWorkout, createWorkout, exerciseFrontmatter, makeId, parseWorkout, SCHEMA_VERSION, type ExerciseDetails, type WeightUnit } from '../src/model.ts';
import type { DatedPlanNote } from '../src/repo/plan-repository.ts';
import { startStandalone } from '../scripts/standalone-server.ts';

async function standaloneFixture(context: TestContext, prefix = 'rep-journal-standalone-') {
  const temporaryBase = resolve(tmpdir());
  const directory = await mkdtemp(join(temporaryBase, prefix));
  const servers: Awaited<ReturnType<typeof startStandalone>>[] = [];
  context.after(async () => {
    await Promise.all(servers.map(({ server }) => new Promise<void>((complete, reject) => {
      server.close((error) => { if (error) reject(error); else complete(); });
      server.closeAllConnections();
    })));
    assert.equal(dirname(resolve(directory)), temporaryBase);
    assert.ok(basename(directory).startsWith(prefix));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  async function open(root: string, unit: WeightUnit = 'lb') {
    const running = await startStandalone(root, 0, unit);
    servers.push(running);
    return running;
  }
  return { directory, open };
}

void test('standalone keeps the last export and retries automatic migration after source repair', async context => {
  const { directory: root, open } = await standaloneFixture(context);
  const journal = join(root, 'Rep Journal');
  const source = join(journal, 'Workouts', 'invalid.json');
  const output = join(journal, 'Exports', 'rep-journal.csv');
  await mkdir(dirname(source), { recursive: true });
  await mkdir(dirname(output));
  await writeFile(source, '{');
  await writeFile(output, 'last complete export');
  const { origin } = await open(root);
  const read = async () => (await fetch(origin + '/api/journal')).json() as Promise<{ issues: string[]; workouts: unknown[] }>;
  const refresh = () => fetch(origin + '/api/exports', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ format: 'automatic-csv' }),
  });
  assert.match((await read()).issues[0], /migration stopped.*invalid\.json/i);
  assert.equal((await refresh()).status, 400);
  assert.equal(await readFile(source, 'utf8'), '{');
  assert.equal(await readFile(output, 'utf8'), 'last complete export');
  const workout = createWorkout('2024-02-29');
  await writeFile(source, JSON.stringify(workout));
  const recovered = await read();
  assert.deepEqual(recovered.issues, []);
  assert.deepEqual(recovered.workouts, [{ path: 'Rep Journal/Workouts/invalid.json', workout }]);
  assert.equal((await refresh()).status, 200);
  assert.equal(await readFile(output, 'utf8'), toCsv((await readImportVault(root)).data));
  assert.deepEqual((await readdir(dirname(source))).sort(), ['2024-02.csv', 'format.rj']);
});

void test('standalone invalidates Progress on external notes, settings, CSV and legacy conflicts', async (context) => {
  const { directory: root, open } = await standaloneFixture(context);
  const journal = join(root, 'Rep Journal');
  const workouts = join(journal, 'Workouts');
  const notes = join(journal, 'Exercises');
  await mkdir(workouts, { recursive: true });
  await mkdir(notes);
  const { origin } = await open(root);
  let cursor = 0;
  const changes = async () => {
    const response = await fetch(`${origin}/api/workout-files?since=${cursor}`);
    assert.equal(response.status, 200);
    return await response.json() as { cursor: number; paths: string[] | null };
  };
  assert.deepEqual((await changes()).paths, []);
  async function expectReset(path: string, text: string) {
    cursor = (await changes()).cursor;
    await writeFile(path, text);
    for (let i = 0; i < 100; i++) {
      const result = await changes();
      if (result.cursor > cursor) {
        assert.equal(result.paths, null, path);
        return;
      }
      await wait(20);
    }
    assert.fail('No refresh signal for ' + path);
  }
  await expectReset(join(notes, 'Exercise.md'), 'Updated');
  await expectReset(join(root, journalSettingsFile), '{"measurementSystem":"metric"}');
  await expectReset(join(workouts, '2004-01.csv'), 'sync in progress');
  await expectReset(join(workouts, 'format.rj'), '{"version":1,"months":["2004-01"]}');
  await expectReset(join(workouts, 'incoming.json'), JSON.stringify(createWorkout('2004-01-01')));
});

void test('standalone journal discovers dated plans without reading outside the configured structure', async (context) => {
  const { directory: fixture, open } = await standaloneFixture(context);
  const root = join(fixture, 'Vault');
  const outside = join(fixture, 'Outside');
  const journalFolder = 'Training/Strength';
  const year = `${journalFolder}/Plans/2024`;
  const first = `${year}/2024-02-29.md`;
  const second = `${year}/2024-02-28 - .5 Mile and Bench.md`;
  const invalid = `${year}/2024-03-01.md`;
  const manual = 'Templates/2024-02-29.md';
  const markdown = '# Strength\n\n## Main\n\n### Bench\n';
  const exerciseId = makeId();
  const exercises = join(root, journalFolder, 'Exercises');
  await mkdir(outside, { recursive: true });
  await mkdir(exercises, { recursive: true });
  await writeFile(join(root, journalSettingsFile), JSON.stringify({ journalFolder }));
  await writeFile(join(exercises, 'Bench Press.md'), `---\n${stringify(exerciseFrontmatter({
    id: exerciseId, name: 'Bench Press', aliases: ['Bench'], equipment: '', loadMode: 'weight', unit: 'lb', archived: false,
  }))}---\n`);
  for (const path of [first, second, manual, `${journalFolder}/Plans/2024-02-29.md`, `${year}/Nested/2024-02-29.md`,
    'Rep Journal/Plans/2024/2024-02-29.md', `${year}/2025-02-28.md`, `${year}/2024-02-30.md`, `${year}/2024-02-291.md`]) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, markdown);
  }
  await writeFile(join(root, invalid), '# Missing sections\n');
  await writeFile(join(root, year, '2024-03-02.md'), markdown + ' '.repeat(maxPlanBytes));
  await writeFile(join(outside, '2025-03-01.md'), markdown);
  await symlink(outside, join(root, journalFolder, 'Plans', '2025'), 'junction');

  const { origin } = await open(root);
  const readJournal = async () => {
    const response = await fetch(`${origin}/api/journal`);
    assert.equal(response.status, 200);
    return await response.json() as { datedPlans: DatedPlanNote[]; issues: string[] };
  };
  const data = await readJournal();
  assert.deepEqual(data.issues, []);
  assert.deepEqual(data.datedPlans.map(({ date, path, title, plan }) => [date, path, title, plan.sections[0].exercises[0].exerciseId]),
    [['2024-02-28', second, 'Strength', exerciseId], ['2024-02-29', first, 'Strength', exerciseId]]);
  const plans = await (await fetch(`${origin}/api/plans`)).json() as Array<{ path: string }>;
  assert.ok(plans.some(({ path }) => path === manual));
  assert.ok(plans.some(({ path }) => path === invalid));
  await writeFile(join(root, second), markdown.replace('Strength', 'Workout!'));
  assert.equal((await readJournal()).datedPlans[0].title, 'Workout!');
  await rm(join(root, first));
  assert.deepEqual((await readJournal()).datedPlans.map(({ path }) => path), [second]);
});

void test('standalone loads existing files and writes only the selected or new workout', async (context) => {
  const { directory: root, open } = await standaloneFixture(context);

  const exercise: ExerciseDetails = {
    name: 'Bench Press', aliases: ['Bench'], equipment: '', loadMode: 'weight', unit: 'lb', archived: false, measurements: ['weight', 'reps'],
  };
  const exerciseId = makeId();
  const rowId = makeId();
  const journalFolder = 'Training/Strength';
  await writeFile(join(root, journalSettingsFile), JSON.stringify({ journalFolder }));
  const writeExercise = async (folder: string, name: string, details: ExerciseDetails, id: string) => {
    const path = join(root, folder, 'Exercises');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, name + '.md'), `---\n${stringify({ ...exerciseFrontmatter({ ...details, id }), custom: 'Keep me' })}---\n\n## Form cue\nKeep the note body.\n`);
  };
  await writeExercise(journalFolder, exercise.name, exercise, exerciseId);
  await writeExercise(journalFolder, 'Row', { ...exercise, name: 'Row', aliases: [] }, rowId);
  await writeExercise('Set Ledger', 'Ignored', { ...exercise, name: 'Ignored', aliases: [] }, makeId());
  const history = changeWorkout(createWorkout('2024-01-01'), { kind: 'add', set: {
    id: makeId(), exerciseId, exerciseName: exercise.name, load: { mode: 'assistance', value: 90, unit: 'lb' },
    reps: 8, warmup: true, durationSeconds: 42, distance: { value: 20, unit: 'yd' },
  } });
  const oldPath = join(root, journalFolder, 'Workouts', '2024-01-01.json');
  await mkdir(dirname(oldPath), { recursive: true });
  await writeFile(oldPath, JSON.stringify(history));
  await mkdir(join(root, 'Exercise'));
  const planPath = 'Exercise/Upper Body Superset.md';
  const planText = '# Upper body\n\n## Pair\nMode: superset\n\n### Bench\n8–10 reps\n\n### Row\n10–12 reps\n';
  await writeFile(join(root, planPath), planText);
  for (const section of ['Exercises', 'Workouts', 'Exports']) {
    const directory = join(root, journalFolder, section);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'Excluded plan.md'), planText);
  }

  const { origin } = await open(root, 'kg');
  const index = await fetch(origin);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /Rep Journal[\s\S]*\/bootstrap\.js/);
  assert.match(await (await fetch(`${origin}/bootstrap.js`)).text(), /import \{ mountJournal \}/);
  const popover = await fetch(`${origin}/popover-fn.js`);
  assert.equal(popover.status, 200);
  assert.match(popover.headers.get('Content-Type') ?? '', /^text\/javascript/);
  assert.match(await (await fetch(`${origin}/popover-license.txt`)).text(), /Copyright .* OddBird/);
  const icons = await fetch(`${origin}/icons.js`);
  assert.equal(icons.status, 200);
  assert.match(icons.headers.get('content-type') ?? '', /^text\/javascript\b/);
  assert.match(await (await fetch(`${origin}/style.css`)).text(), /\.rep-journal-modern \{[\s\S]*var\(--background-primary/);
  const journal = await (await fetch(`${origin}/api/journal`)).json() as {
    today: string; unit: string; exercises: Array<{ id: string }>; workouts: unknown[]; vaultKey: string;
  };
  assert.equal(journal.unit, 'kg');
  assert.equal(journal.exercises.length, 2);
  assert.equal(journal.workouts.length, 1);

  const plans: unknown = await (await fetch(`${origin}/api/plans`)).json();
  assert.deepEqual(plans, [{ path: planPath, title: 'Upper body' }]);
  const parsed = await (await fetch(`${origin}/api/plan?path=${encodeURIComponent(planPath)}`)).json() as { plan: { sections: Array<{ exercises: Array<{ exerciseId: string }>; superset: boolean }> } };
  assert.equal(parsed.plan.sections[0].superset, true);
  assert.deepEqual(parsed.plan.sections[0].exercises.map((entry) => entry.exerciseId), [exerciseId, rowId]);
  const escape = await fetch(`${origin}/api/plan?path=${encodeURIComponent('../outside.md')}`);
  assert.equal(escape.status, 400);
  await writeFile(join(root, journalSettingsFile), JSON.stringify({ journalFolder: 'Different folder' }));

  const payload = { date: journal.today, workoutId: null, exerciseId, setId: makeId(), values: { weight: 42, reps: 9 } };
  const post = (body: unknown, source = origin) => fetch(`${origin}/api/sets`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: source }, body: JSON.stringify(body),
  });
  assert.equal((await post(payload, 'https://example.com')).status, 403);
  assert.equal((await post({ ...payload, date: '2024-01-01' })).status, 400);
  assert.equal((await post({ ...payload, values: { weight: 42, reps: 0 } })).status, 400);
  const initial = await post(payload);
  assert.equal(initial.status, 200);
  const saved = await initial.json() as { path: string; workout: { id: string } };
  assert.equal(saved.path, `${journalFolder}/Workouts/${journal.today.slice(0, 4)}/${journal.today}.json`);
  assert.equal((await post(payload)).status, 200);
  const append = await post({ ...payload, workoutId: saved.workout.id, setId: makeId(), exerciseId: rowId });
  assert.equal(append.status, 200, append.ok ? undefined : await append.text());
  const another = await post({ ...payload, workoutId: null, setId: makeId() });
  assert.equal(another.status, 200);
  const second = await another.json() as { path: string };
  assert.equal(second.path, `${journalFolder}/Workouts/${journal.today.slice(0, 4)}/${journal.today}-2.json`);
  const readSession = async (key: string) => {
    const ledger = await readImportVault(root, journalFolder);
    assert.deepEqual(ledger.issues, []);
    return ledger.data.workouts.find(file => file.path === key)!.workout;
  };
  const historyKey = `${journalFolder}/Workouts/2024-01-01.json`;
  assert.equal(await readFile(join(root, journalFolder, 'Workouts-legacy-v1', '2024-01-01.json'), 'utf8'), JSON.stringify(history));
  await assert.rejects(readFile(oldPath), { code: 'ENOENT' });
  const updated = await readSession(saved.path);
  assert.deepEqual(updated.sets.map(({ exerciseId: id }) => id), [exerciseId, rowId]);
  assert.deepEqual(updated.sets[0].load, { mode: 'weight', value: 42, unit: 'kg' });
  assert.deepEqual(await readSession(historyKey), history);
  assert.equal(await readFile(join(root, planPath), 'utf8'), planText);

  const personalRecord = { ...payload, workoutId: saved.workout.id, setId: makeId(), values: { weight: 45, reps: 9 } };
  const recordResponse = await post(personalRecord);
  assert.equal(recordResponse.status, 200);
  const earned = await recordResponse.json() as { personalRecord?: true; personalRecordSetIds: Record<string, string[]> };
  assert.equal(earned.personalRecord, true);
  assert.deepEqual(earned.personalRecordSetIds, { [saved.workout.id]: [personalRecord.setId] });
  const replayResponse = await post(personalRecord);
  assert.equal(replayResponse.status, 200);
  const replayed = await replayResponse.json() as typeof earned;
  assert.equal(replayed.personalRecord, undefined);
  assert.deepEqual(replayed.personalRecordSetIds, earned.personalRecordSetIds);
  const report = await (await fetch(`${origin}/api/progress?exercise=${exerciseId}`)).json() as {
    sessions: Array<{ id: string; personalRecordIndices?: number[] }>;
  };
  assert.deepEqual(report.sessions.find(({ id }) => id === saved.workout.id)?.personalRecordIndices, [1]);

  const edit = (path: string, body: unknown, source = origin) => fetch(`${origin}/api/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: source }, body: JSON.stringify(body),
  });
  const historical = { date: history.date, workoutId: history.id };
  const change = { kind: 'edit', original: history.sets[0], values: { weight: 75, reps: 7, time: 50, distance: 25 } };
  assert.equal((await edit('workout-edits', { ...historical, change }, 'https://example.com')).status, 403);
  assert.equal((await edit('workout-edits', { ...historical, change })).status, 200);
  const corrected = await readSession(historyKey);
  assert.deepEqual(corrected.sets[0], {
    ...history.sets[0], load: { mode: 'assistance', value: 75, unit: 'lb' }, reps: 7,
    durationSeconds: 50, distance: { value: 25, unit: 'yd' },
  });
  assert.equal((await edit('workout-edits', { ...historical, change: { kind: 'remove', original: history.sets[0] } })).status, 400);
  assert.equal((await edit('workout-edits', { ...historical, change: { kind: 'notes', original: '', value: 'Historical note' } })).status, 200);
  assert.equal((await edit('workout-edits', { ...historical, change: { kind: 'notes', original: '', value: 'Other note' } })).status, 400);
  assert.equal((await edit('workout-edits', { ...historical, change: { kind: 'remove', original: corrected.sets[0] } })).status, 200);
  assert.deepEqual(await readSession(historyKey), { ...history, notes: 'Historical note', sets: [] });
  const notesOnly = {
    date: journal.today, workoutId: null, newWorkoutId: makeId(), change: { kind: 'notes', original: '', value: 'Note only' },
  };
  assert.equal((await edit('workout-edits', notesOnly)).status, 200);
  assert.equal((await edit('workout-edits', notesOnly)).status, 200);
  const notePath = `${journalFolder}/Workouts/${journal.today.slice(0, 4)}/${journal.today}-3.json`;
  const newWorkout = await readSession(notePath);
  assert.equal(newWorkout.id, notesOnly.newWorkoutId);
  assert.equal(newWorkout.notes, 'Note only');

  const original = journal.exercises.find(({ id }) => id === exerciseId);
  const values = { name: 'Incline Bench', aliases: ['Bench'], measurements: ['weight', 'reps', 'distance'], distanceUnit: 'km',
    archived: true, tags: [{ group: 'movement', name: 'Push' }] };
  const exerciseEdit = { exerciseId, original, values };
  assert.equal((await edit('exercises', exerciseEdit, 'https://example.com')).status, 403);
  const archivedResponse = await edit('exercises', exerciseEdit);
  assert.equal(archivedResponse.status, 200);
  const archived = await archivedResponse.json() as { id: string; aliases: string[]; archived: boolean; distanceUnit?: string };
  assert.equal(archived.id, exerciseId);
  assert.equal(archived.archived, true);
  assert.deepEqual(archived.aliases, ['Bench', 'Bench Press']);
  const exerciseText = await readFile(join(root, journalFolder, 'Exercises', 'Bench Press.md'), 'utf8');
  assert.match(exerciseText, /^custom: Keep me$/m);
  assert.ok(exerciseText.endsWith('\n\n## Form cue\nKeep the note body.\n'));
  assert.equal((await edit('exercises', exerciseEdit)).status, 400);
  assert.equal((await edit('exercises', { exerciseId, original: archived, values: { ...values, archived: false, distanceUnit: null } })).status, 200);
  const reloadedExercise = (await readImportVault(root, journalFolder)).data.exercises.find(({ id }) => id === exerciseId);
  assert.ok(reloadedExercise);
  assert.equal(reloadedExercise.distanceUnit, undefined);
  assert.doesNotMatch(await readFile(join(root, journalFolder, 'Exercises', 'Bench Press.md'), 'utf8'), /^distance_unit:/m);
  const press = { exerciseId: makeId(), original: null, values: { ...values, name: 'Overhead Press', aliases: [], archived: false } };
  assert.equal((await edit('exercises', press)).status, 200);
  assert.equal((await edit('exercises', press)).status, 200);
  assert.match(await readFile(join(root, journalFolder, 'Exercises', 'Overhead Press.md'), 'utf8'), /## Exercise guides/);

  const state = await (await fetch(`${origin}/api/journal`)).json() as { starters: Array<{ id: string; name: string }> };
  const starter = state.starters.find(({ name }) => name === 'Hip Flexor Stretch');
  assert.ok(starter);
  const created = await edit('exercises', { starterId: starter.id });
  assert.equal(created.status, 200);
  const savedStarter = await created.json() as { id: string; path: string };
  assert.equal(savedStarter.id, starter.id);
  assert.match(savedStarter.path, /Hip Flexor Stretch\.md$/);
  const datedSet = { date: history.date, workoutId: null, exerciseId: starter.id, setId: makeId(), values: { time: '1:15' } };
  assert.equal((await post(datedSet)).status, 400);
  const dated = await post({ ...datedSet, selectedDate: true });
  assert.equal(dated.status, 200);
  const datedPath = (await dated.json() as { path: string }).path;
  assert.equal(datedPath, `${journalFolder}/Workouts/2024/${history.date}-2.json`);
  const backdatedSet = (await readSession(datedPath)).sets[0];
  assert.equal(backdatedSet.durationSeconds, 75);
  assert.equal(backdatedSet.loggedAt, undefined);
  const latest = await readSession(notePath);
  const timingPayload = { ...payload, exerciseId: starter.id, values: { time: '1:30' }, automaticSession: true };
  const latestSet = await post({ ...timingPayload, setId: makeId() });
  assert.equal(latestSet.status, 200, latestSet.ok ? undefined : await latestSet.text());
  const active = await latestSet.json() as { workout: ReturnType<typeof parseWorkout> };
  assert.equal(active.workout.id, latest.id);
  assert.ok(active.workout.sets[0].loggedAt);
  const idle = {
    ...active.workout, createdAt: new Date(Date.now() + 60_000).toISOString(),
    sets: [{ ...active.workout.sets[0], loggedAt: new Date(Date.now() - 61 * 60_000).toISOString() }],
  };
  const earlierLoggedAt = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  await updateMonth(journalFolder, journal.today, desktopMonthWriter(root), files => {
    for (const [i, { path, workout }] of files.entries()) {
      if (path === saved.path || path === second.path) {
        files[i] = { path, workout: { ...workout, sets: workout.sets.map(set => ({ ...set, loggedAt: earlierLoggedAt })) } };
      } else if (path === notePath) files[i] = { path, workout: idle };
    }
  });
  const automatic = { ...timingPayload, workoutId: idle.id, setId: makeId() };
  const rolled = await post(automatic);
  assert.equal(rolled.status, 200);
  const newSession = await rolled.json() as { workout: ReturnType<typeof parseWorkout> };
  assert.notEqual(newSession.workout.id, latest.id);
  assert.equal(newSession.workout.sets.length, 1);
  const retried = await post(automatic);
  assert.equal(retried.status, 200);
  assert.deepEqual((await retried.json() as typeof newSession).workout, newSession.workout);
  const next = await post({ ...automatic, setId: makeId() });
  assert.equal(next.status, 200);
  assert.equal((await next.json() as typeof newSession).workout.id, newSession.workout.id);
  const manual = await post({ ...automatic, automaticSession: false, setId: makeId() });
  assert.equal(manual.status, 200);
  assert.equal((await manual.json() as typeof newSession).workout.id, idle.id);
  assert.equal(await readFile(join(root, journalFolder, 'Exports', 'rep-journal.csv'), 'utf8'), toCsv((await readImportVault(root, journalFolder)).data));
  assert.ok(!(await readdir(root)).includes('Different folder'));
  const restarted = await open(root, 'kg');
  const restartedJournal = await (await fetch(`${restarted.origin}/api/journal`)).json() as { vaultKey: string; workouts: unknown[] };
  assert.notEqual(restartedJournal.vaultKey, journal.vaultKey);
  assert.deepEqual(restartedJournal.workouts, []);
});

void test('standalone progress and export use the active journal and preserve the CSV when refresh fails', async (context) => {
  const { directory: root, open } = await standaloneFixture(context, 'rep-journal-exports-');

  const exerciseId = makeId();
  const missingId = makeId();
  const folder = join(root, 'Set Ledger');
  await writeFile(join(root, journalSettingsFile), JSON.stringify({ journalFolder: 'Set Ledger' }));
  const folderPath = join(folder, 'Workouts');
  await mkdir(folderPath, { recursive: true });
  await mkdir(join(folder, 'Exercises'));
  const note = { id: exerciseId, name: 'Bench press', aliases: ['Bench'], archived: true, equipment: 'Barbell',
    loadMode: 'weight', unit: 'lb', tags: [{ group: 'role', name: 'Main' }] } as const;
  const notePath = join(folder, 'Exercises', 'Bench.md');
  const noteText = `---\n${stringify(exerciseFrontmatter({ ...note, aliases: [...note.aliases], tags: [...note.tags] }))}---\n`;
  await writeFile(notePath, noteText);
  const date = '2024-01-01';
  const early = changeWorkout({ ...createWorkout(date), createdAt: `${date}T09:00:00.000Z`, notes: 'Private note' }, { kind: 'add', set: {
    id: makeId(), exerciseId, exerciseName: 'Bench', load: { mode: 'weight', value: 88, unit: 'lb' }, reps: 8, warmup: false,
  } });
  const later = { ...createWorkout(date), schemaVersion: SCHEMA_VERSION, createdAt: `${date}T18:00:00.000Z`, sets: [
    { ...early.sets[0], id: makeId(), load: { mode: 'weight' as const, value: 50, unit: 'kg' as const }, reps: 5 },
    { ...early.sets[0], id: makeId(), load: undefined, reps: 6 },
    { id: makeId(), exerciseId: missingId, exerciseName: 'Historic carry', distance: { value: 20, unit: 'yd' as const }, warmup: false },
  ] };
  await writeFile(join(folderPath, `${date}.json`), JSON.stringify(early));
  await writeFile(join(folderPath, `${date}-2.json`), JSON.stringify(later));
  const earlyPath = join(folder, 'Workouts-legacy-v1', `${date}.json`);
  const laterPath = join(folder, 'Workouts-legacy-v1', `${date}-2.json`);
  const { origin } = await open(root, 'kg');
  const csvPath = join(folder, 'Exports', 'rep-journal.csv');
  const initialExport = await fetch(`${origin}/api/exports`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ format: 'automatic-csv' }),
  });
  assert.equal(initialExport.status, 200);
  const originalData = (await readImportVault(root)).data;
  assert.deepEqual(originalData.issues, []);
  assert.equal(await readFile(csvPath, 'utf8'), toCsv(originalData));
  const page = await fetch(origin);
  assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self' 'wasm-unsafe-eval';/);
  assert.doesNotMatch(page.headers.get('content-security-policy') ?? '', /'unsafe-eval'|'unsafe-inline'/);
  const binary = await fetch(`${origin}/svgplot/line-engine.wasm`);
  assert.equal(binary.status, 200);
  assert.equal(binary.headers.get('content-type'), 'application/wasm');
  assert.deepEqual(new Uint8Array(await binary.arrayBuffer()).slice(0, 4), new Uint8Array([0, 97, 115, 109]));
  for (const asset of ['charts.js', 'line.js', 'line-engine.mjs']) {
    const response = await fetch(`${origin}/svgplot/${asset}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/javascript/);
    assert.ok((await response.text()).length > 0);
  }
  const report = await (await fetch(`${origin}/api/progress?exercise=${exerciseId}`)).json() as {
    selected: { aliases: string[]; archived: boolean }; unit: string; tags: unknown[];
    weeklyVolume: Array<{ date: string; sets: number; reps: number; weight: number }>;
    sessions: Array<{ id: string; number: number; sets: string[]; estimatedMax: number }>;
    trend: Array<{ date: string; sessionId: string; number: number; value: number; set: string; formulas: { epley: number; brzycki: number } }>;
  };
  assert.deepEqual(report.selected.aliases, ['Bench']);
  assert.equal(report.selected.archived, true);
  assert.deepEqual(report.tags, [{ group: 'role', name: 'Main' }]);
  assert.equal(report.unit, 'kg');
  assert.deepEqual(report.weeklyVolume, [{ date, sets: 3, reps: 19, weight: 50 * 5 + 88 * 0.45359237 * 8 }]);
  assert.deepEqual(report.sessions.map(({ id, number, sets }) => ({ id, number, sets })), [
    { id: later.id, number: 2, sets: ['5 reps · 50 kg', '6 reps'] },
    { id: early.id, number: 1, sets: ['8 reps · 39.92 kg'] },
  ]);
  const epley = 50 * (1 + 5 / 30);
  const brzycki = 50 * 36 / (37 - 5);
  assert.equal(report.sessions[0].estimatedMax, (epley + brzycki) / 2);
  assert.deepEqual(report.trend[1].formulas, { epley, brzycki });
  assert.deepEqual(report.trend.map(({ sessionId, date, number, set }) => ({ sessionId, date, number, set })), [
    { sessionId: early.id, date, number: 1, set: '8 reps · 39.92 kg' },
    { sessionId: later.id, date, number: 2, set: '5 reps · 50 kg' },
  ]);
  assert.equal(report.trend[0].value, report.sessions[1].estimatedMax);
  assert.equal(report.trend[1].value, report.sessions[0].estimatedMax);
  const missing = await (await fetch(`${origin}/api/progress?exercise=${missingId}`)).json() as {
    selected: { name: string; missingNote: boolean }; sessions: Array<{ sets: string[] }>;
    trend: unknown[];
  };
  assert.equal(missing.selected.name, 'Historic carry');
  assert.equal(missing.selected.missingNote, true);
  assert.deepEqual(missing.sessions[0].sets, ['0.02 km']);
  assert.deepEqual(missing.trend, []);

  const post = (route: string, body: unknown, source = origin) => fetch(`${origin}/api/${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: source }, body: JSON.stringify(body),
  });
  assert.equal((await post('settings', { measurementSystem: 'imperial' }, 'https://example.com')).status, 403);
  assert.equal((await post('settings', { measurementSystem: 'inches' })).status, 400);
  const lock = join(root, `${journalSettingsFile}.lock`);
  await writeFile(lock, '');
  const busy = await post('settings', { measurementSystem: 'imperial' });
  assert.equal(busy.status, 400);
  assert.deepEqual(await busy.json(), { error: 'Journal settings are being saved. If the error persists after closing Obsidian and stopping the standalone server, remove .rep-journal.json.lock at the vault root and try again.' });
  assert.deepEqual(JSON.parse(await readFile(join(root, journalSettingsFile), 'utf8')), { journalFolder: 'Set Ledger' });
  await rm(lock);
  assert.equal((await post('settings', { measurementSystem: 'imperial' })).status, 200);
  assert.deepEqual(JSON.parse(await readFile(join(root, journalSettingsFile), 'utf8')), {
    journalFolder: 'Set Ledger', measurementSystem: 'imperial',
  });
  const imperial = await (await fetch(`${origin}/api/progress?exercise=${exerciseId}`)).json() as typeof report;
  assert.equal(imperial.unit, 'lb');
  assert.deepEqual(imperial.sessions[1].sets, ['8 reps · 88 lb']);
  assert.equal(await readFile(earlyPath, 'utf8'), JSON.stringify(early));
  assert.equal(await readFile(laterPath, 'utf8'), JSON.stringify(later));
  assert.equal(await readFile(csvPath, 'utf8'), toCsv(originalData));
  assert.equal((await post('settings', { measurementSystem: 'metric' })).status, 200);

  assert.equal((await post('exports', { format: 'csv' }, 'https://example.com')).status, 403);
  assert.equal((await post('exports', { format: '../workouts/escape.json' })).status, 400);
  for (const [format, text] of [['csv', toCsv(originalData)], ['json', toJson(originalData)]] as const) {
    const response = await post('exports', { format });
    assert.equal(response.status, 200);
    const { path } = await response.json() as { path: string };
    assert.match(path, /^Set Ledger\/Exports\/rep-journal-\d{4}-\d{2}-\d{2}-[0-9a-f]{8}\.(csv|json)$/);
    assert.equal(await readFile(join(root, path), 'utf8'), text);
  }
  const options = { from: date, to: date, goal: 'Build strength', equipment: 'Rack', daysPerWeek: 3, includeNotes: false };
  assert.equal((await post('context', { ...options, to: '2023-12-31' })).status, 400);
  assert.equal((await post('context', { ...options, daysPerWeek: 2.5 })).status, 400);
  const preview = await (await post('context', options)).json() as { text: string };
  assert.match(preview.text, /"availableEquipment": "Rack"/);
  assert.match(preview.text, /"daysPerWeek": 3/);
  assert.match(preview.text, /"latestEstimated1RM"/);
  assert.doesNotMatch(preview.text, /Private note/);
  const withNotes = await (await post('context', { ...options, includeNotes: true })).json() as { text: string };
  assert.match(withNotes.text, /Private note/);
  assert.equal(await readFile(earlyPath, 'utf8'), JSON.stringify(early));
  assert.equal(await readFile(notePath, 'utf8'), noteText);

  const corruptPath = join(folderPath, `${date}-3.json`);
  await writeFile(corruptPath, 'broken');
  assert.equal((await post('exports', { format: 'automatic-csv' })).status, 400);
  assert.equal(await readFile(csvPath, 'utf8'), toCsv(originalData));
  await rm(corruptPath);
  assert.equal((await post('exports', { format: 'automatic-csv' })).status, 200);

  const backupPath = `${csvPath}.bak`;
  await rename(csvPath, backupPath);
  await mkdir(csvPath);
  const change = { kind: 'remove', original: later.sets[1] };
  const saved = await post('workout-edits', { date, workoutId: later.id, change });
  assert.equal(saved.status, 200, saved.ok ? undefined : await saved.text());
  assert.equal((await readImportVault(root)).data.workouts.find(file => file.workout.id === later.id)!.workout.sets.length, 2);
  assert.equal(await readFile(laterPath, 'utf8'), JSON.stringify(later));
  assert.equal(await readFile(backupPath, 'utf8'), toCsv(originalData));
  const { automaticCsvError } = await (await fetch(`${origin}/api/exports`)).json() as { automaticCsvError?: string };
  assert.ok(automaticCsvError);
  await rmdir(csvPath);
  assert.equal((await post('exports', { format: 'automatic-csv' })).status, 200);
  assert.equal(await readFile(csvPath, 'utf8'), toCsv((await readImportVault(root)).data));

  const revised = await post('workout-edits', {
    date, workoutId: later.id, change: { kind: 'edit', original: later.sets[0], values: { weight: 50, reps: 8 } },
  });
  assert.equal(revised.status, 200);
  const historicalRecords = async () => {
    const progress = await (await fetch(`${origin}/api/progress?exercise=${exerciseId}`)).json() as {
      sessions: Array<{ id: string; personalRecordIndices?: number[] }>;
    };
    return progress.sessions.find(({ id }) => id === later.id)?.personalRecordIndices;
  };
  assert.deepEqual(await historicalRecords(), [0]);
  const corrected = await post('workout-edits', {
    date, workoutId: early.id, change: { kind: 'edit', original: early.sets[0], values: { weight: 180, reps: 8 } },
  });
  assert.equal(corrected.status, 200);
  assert.equal(await historicalRecords(), undefined);
});
