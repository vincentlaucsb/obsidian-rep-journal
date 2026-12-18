import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { matchesExerciseName, starterExercises } from '../src/catalog.ts';
import { toCsv, toJson } from '../src/exports.ts';
import { maxPlanBytes, type ExerciseEditInput } from '../src/journal-workflow.ts';
import { createWorkout, localDate, makeDaySetId, makeId, type ExerciseDetails, type WorkoutFile, type WorkoutSet } from '../src/model.ts';
import { parseWorkoutCsv, serializeWorkoutCsv } from '../src/workout-csv.ts';
import { formatPath, monthPath } from '../src/repo/partitions.ts';
import { normalizeJournalFolder, parseJournalFolder } from '../src/journal-paths.ts';
import { createObsidianJournalAdapter } from '../src/obsidian-journal-adapter.ts';
import { MemoryVault } from './fixtures/obsidian.ts';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'obsidian') return { url: new URL('./fixtures/obsidian.ts', import.meta.url).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { LedgerRepository } = await import('../src/repository.ts');
hooks.deregister();

const details: ExerciseDetails = {
  name: 'Bench press', aliases: ['Bench'], equipment: 'Barbell', loadMode: 'weight', unit: 'lb', archived: false,
};

const journalRoot = 'Rep Journal';
const workoutsRoot = journalRoot + '/Workouts';
const marker = formatPath(journalRoot);
const month = (date: string) => monthPath(journalRoot, date);
const singleWorkoutCsv = ({ path, workout }: WorkoutFile) =>
  serializeWorkoutCsv([{ path: path.slice(workoutsRoot.length + 1), workout }]);

void test('native dated plan discovery reads valid notes in the configured plan year folders', async () => {
  const vault = new MemoryVault();
  const root = 'Training/Strength';
  const repository = new LedgerRepository(vault, root);
  const exercise = await repository.saveExercise(details);
  const plans = `${root}/Plans`;
  const year = `${plans}/2024`;
  const first = `${year}/2024-02-29.md`;
  const second = `${year}/2024-02-29 - Assistance.md`;
  const invalid = `${year}/2024-03-01.md`;
  const manual = 'Templates/2024-02-29.md';
  const markdown = '# Strength\n\n## Main\n\n### Bench\n';
  for (const folder of [plans, year, `${plans}/2025`, `${year}/Nested`, 'Templates']) await vault.createFolder(folder);
  for (const path of [first, second, manual, `${plans}/2024-02-29.md`, `${plans}/2025/2024-02-29.md`,
    `${year}/2024-02-30.md`, `${year}/2024-02-291.md`, `${year}/2024-02-29 - .md`,
    `${year}/Workout 2024-02-29.md`, `${year}/Nested/2024-02-29.md`]) {
    await vault.create(path, markdown);
  }
  await vault.create(invalid, '# Missing sections\n');
  const oversized = await vault.create(`${year}/2024-03-02.md`, markdown);
  oversized.stat.size = maxPlanBytes + 1;
  const adapter = createObsidianJournalAdapter(vault, repository, {
    vaultKey: 'memory-vault', weightUnit: () => 'lb',
    reportExportError: (error) => assert.fail(String(error)), openExerciseNote: () => undefined,
  });
  const data = await adapter.loadJournal();
  assert.deepEqual(data.issues, []);
  assert.deepEqual(data.datedPlans.map(({ date, path, title, plan }) => ({ date, path, title, exercise: plan.sections[0].exercises[0].exerciseId })),
    [second, first].map((path) => ({ date: '2024-02-29', path, title: 'Strength', exercise: exercise.id })));
  assert.equal((await adapter.loadJournal()).datedPlans[0], data.datedPlans[0]);
  await vault.adapter.write(second, markdown.replace('Strength', 'Workout!'));
  assert.equal((await adapter.loadJournal()).datedPlans[0].title, 'Workout!');
  const archived = await repository.saveExercise({ ...exercise, archived: true }, exercise);
  assert.deepEqual((await adapter.loadJournal()).datedPlans, []);
  await repository.saveExercise({ ...archived, archived: false }, archived);
  assert.equal((await adapter.loadJournal()).datedPlans.length, 2);
  const list = await adapter.listPlans();
  assert.ok(list.some(({ path }) => path === manual));
  assert.ok(list.some(({ path }) => path === invalid));
  assert.match((await adapter.readPlan(invalid)).issues?.[0].message ?? '', /Add a ## heading/);
  const moved = `${year}/2024-03-03.md`;
  vault.rename(first, moved);
  assert.deepEqual((await adapter.loadJournal()).datedPlans.map(({ date, path }) => [date, path]),
    [['2024-02-29', second], ['2024-03-03', moved]]);
});

void test('native plan picker reuses both matches and misses and retries unreadable notes', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  const exercise = await repository.saveExercise(details);
  await vault.createFolder('Templates');
  const note = 'Templates/Strength.md';
  const unrelated = 'Templates/Ordinary.md';
  const markdown = '# First\n\n## Main\n\n### Bench\n';
  const file = await vault.create(note, markdown);
  await vault.create(unrelated, '# Meeting notes\n');
  let statAvailable = true;
  const adapter = createObsidianJournalAdapter(vault, repository, {
    vaultKey: 'memory-vault', weightUnit: () => 'lb', reportExportError: () => undefined, openExerciseNote: () => undefined,
    statFile: (path) => statAvailable ? vault.diskStat(path) : Promise.resolve(undefined),
  });
  const reads: string[] = [];
  let fail = true;
  const read = vault.adapter.read;
  vault.adapter.read = (path) => {
    if (path.startsWith('Templates/')) reads.push(path);
    if (path === note && fail) {
      fail = false;
      return Promise.reject(new Error('Temporary read failure'));
    }
    return read(path);
  };
  assert.deepEqual(await adapter.listPlans(), []);
  assert.deepEqual(reads.splice(0), [note, unrelated]);
  assert.deepEqual(await adapter.listPlans(), [{ path: note, title: 'First' }]);
  assert.deepEqual(reads.splice(0), [note]);
  assert.deepEqual(await adapter.listPlans(), [{ path: note, title: 'First' }]);
  assert.equal(reads.length, 0);

  const { mtime } = file.stat;
  await vault.adapter.write(note, markdown.replace('First', 'Other'));
  file.stat.mtime = mtime;
  assert.deepEqual(await adapter.listPlans(), [{ path: note, title: 'Other' }]);
  assert.deepEqual(reads.splice(0), [note]);

  const archived = await repository.saveExercise({ ...exercise, archived: true }, exercise);
  assert.deepEqual(await adapter.listPlans(), []);
  assert.deepEqual(reads.splice(0), [note]);
  await repository.saveExercise({ ...archived, archived: false }, archived);
  const renamed = 'Templates/New name.md';
  vault.rename(note, renamed);
  assert.deepEqual(await adapter.listPlans(), [{ path: renamed, title: 'Other' }]);
  assert.deepEqual(reads.splice(0), [renamed]);
  vault.delete(renamed);
  assert.deepEqual(await adapter.listPlans(), []);
  assert.equal(reads.length, 0);

  statAvailable = false;
  assert.deepEqual(await adapter.listPlans(), []);
  await vault.adapter.write(unrelated, markdown);
  assert.deepEqual(await adapter.listPlans(), [{ path: unrelated, title: 'First' }]);
  assert.deepEqual(reads, [unrelated, unrelated]);
});

void test('the native workout log initializes CSV without exporting on startup', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  const bench = await repository.saveExercise(details);
  const row = await repository.saveExercise({ ...details, name: 'Row', aliases: [] });
  await vault.createFolder('Exercise');
  const path = 'Exercise/Upper body.md';
  await vault.create(path, '# Upper body\n\n## Pair\nMode: superset\n\n### Bench\n\n### Row\n');
  const exportErrors: unknown[] = [];
  const adapter = createObsidianJournalAdapter(vault, repository, {
    vaultKey: 'memory-vault', weightUnit: () => 'lb',
    reportExportError: (error) => { exportErrors.push(error); }, openExerciseNote: () => undefined,
  });
  const journal = await adapter.loadJournal();
  assert.equal(vault.getFolderByPath('Rep Journal/Exports'), null);
  assert.deepEqual((await vault.adapter.list(workoutsRoot)).files, [marker]);
  assert.equal(journal.unit, 'lb');
  assert.deepEqual(await adapter.listPlans(), [{ path, title: 'Upper body' }]);
  const { plan } = await adapter.readPlan(path);
  assert.deepEqual(plan?.sections[0].exercises.map(({ exerciseId }) => exerciseId), [bench.id, row.id]);

  const input = { date: journal.today, workoutId: null, exerciseId: bench.id, setId: adapter.makeSetId(), values: { weight: 45, reps: 8 } };
  const [first, retry] = await Promise.all([adapter.saveSet(input, 'kg'), adapter.saveSet(input, 'kg')]);
  assert.deepEqual(first, retry);
  assert.equal(first.path, `Rep Journal/Workouts/${journal.today.slice(0, 4)}/${journal.today}.json`);
  assert.deepEqual(first.workout.sets[0].load, { mode: 'weight', value: 45, unit: 'kg' });
  const append = await adapter.saveSet({ ...input, workoutId: first.workout.id, setId: adapter.makeSetId(), exerciseId: row.id }, 'lb');
  assert.deepEqual(append.workout.sets.map(({ exerciseId }) => exerciseId), [bench.id, row.id]);

  await adapter.refreshAutomaticCsv();
  assert.match(await vault.adapter.read('Rep Journal/Exports/rep-journal.csv'), /Row/);
  const { selected, sessions, trend, unit } = await adapter.readProgress(bench.id);
  assert.deepEqual(selected?.aliases, ['Bench']);
  assert.equal(unit, 'lb');
  assert.deepEqual(sessions.map(({ id, sets }) => ({ id, sets })), [{ id: first.workout.id, sets: ['8 reps · 99.21 lb'] }]);
  const weight = 45 / 0.45359237;
  const epley = weight * (1 + 8 / 30);
  const brzycki = weight * 36 / (37 - 8);
  const estimate = (epley + brzycki) / 2;
  assert.deepEqual(trend[0].formulas, { epley, brzycki });
  assert.equal(sessions[0].estimatedMax, estimate);
  const data = await repository.read();
  assert.equal(await vault.adapter.read(await adapter.saveExport('csv')), toCsv(data));
  assert.equal(await vault.adapter.read(await adapter.saveExport('json')), toJson(data));
  const context = { from: journal.today, to: journal.today, goal: 'Build strength', equipment: 'Rack', daysPerWeek: 3, includeNotes: false };
  const preview = await adapter.prepareContext(context);
  assert.match(preview, /"goal": "Build strength"/);
  assert.match(preview, /mean of the Epley and Brzycki estimates/);
  assert.ok(preview.includes(`"value": ${estimate}`));
  await assert.rejects(adapter.prepareContext({ ...context, daysPerWeek: 8 }), /Days per week/);

  const idle = { ...append.workout, sets: append.workout.sets.map((set) => ({
    ...set, loggedAt: new Date(Date.now() - 61 * 60_000).toISOString(),
  })) };
  await vault.adapter.write(month(idle.date), await singleWorkoutCsv({ path: append.path, workout: idle }));
  const manual = await adapter.saveSet({ ...input, workoutId: idle.id, setId: makeId() }, 'kg');
  assert.equal(manual.workout.id, idle.id);
  assert.ok(manual.workout.sets.at(-1)?.loggedAt);
  await adapter.refreshAutomaticCsv();
  const expired = { ...manual.workout, sets: manual.workout.sets.map((set) => ({ ...set, loggedAt: idle.sets[0].loggedAt })) };
  await vault.adapter.write(month(expired.date), await singleWorkoutCsv({ path: append.path, workout: expired }));
  const automatic = { ...input, automaticSession: true, workoutId: idle.id, setId: makeId() };
  const rolled = await adapter.saveSet(automatic, 'kg');
  assert.notEqual(rolled.workout.id, idle.id);
  assert.equal(rolled.workout.sets.length, 1);
  assert.deepEqual((await adapter.saveSet(automatic, 'kg')).workout, rolled.workout);
  await adapter.refreshAutomaticCsv();
  assert.equal(await vault.adapter.read('Rep Journal/Exports/rep-journal.csv'), toCsv(await repository.read()));
  assert.deepEqual(exportErrors, []);
});

void test('the native workout log corrects historical workouts and manages exercise notes', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  const exercise = await repository.saveExercise(details);
  await vault.adapter.process(exercise.path, (text) => `${text}\nPrivate setup cue.\n`);
  const opened: string[] = [];
  const adapter = createObsidianJournalAdapter(vault, repository, {
    vaultKey: 'memory-vault', weightUnit: () => 'lb',
    reportExportError: (error) => assert.fail(String(error)), openExerciseNote: ({ path }) => { opened.push(path); },
  });
  const date = '2024-01-06';
  const set: WorkoutSet = {
    id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5,
    load: { mode: 'assistance', value: 60, unit: 'kg' }, warmup: true,
  };
  const saved = await repository.saveWorkout(date, { kind: 'add', set });
  const target = { date, workoutId: saved.workout.id };
  const edited = await adapter.editWorkout({ ...target, change: { kind: 'edit', original: set, values: { reps: 9, weight: 55 } } });
  const updated = { ...set, reps: 9, load: { ...set.load, value: 55 } };
  assert.deepEqual(edited.workout.sets[0], updated);
  await assert.rejects(adapter.editWorkout({ ...target, change: { kind: 'remove', original: set } }), /changed/);
  await adapter.editWorkout({ ...target, change: { kind: 'remove', original: edited.workout.sets[0] } });
  const noted = await adapter.editWorkout({ ...target, change: { kind: 'notes', original: '', value: 'Historical note' } });
  assert.deepEqual(noted, { ...saved, workout: { ...saved.workout, sets: [], notes: 'Historical note' }, personalRecordSetIds: {} });
  await assert.rejects(adapter.editWorkout({ ...target, change: { kind: 'notes', original: '', value: 'Stale note' } }), /changed/);

  const today = await adapter.loadJournal();
  const stretch = today.starters.find(({ name }) => name === 'Hip Flexor Stretch');
  assert.ok(stretch);
  const [starter, sameStarter] = await Promise.all([adapter.addStarter(stretch.id), adapter.addStarter(stretch.id)]);
  assert.deepEqual(starter, sameStarter);
  assert.equal(starter.id, stretch.id);
  assert.ok(!(await adapter.loadJournal()).starters.some(({ id }) => id === starter.id));
  const historicalInput = { date, workoutId: null, exerciseId: starter.id, setId: adapter.makeSetId(), values: { time: '1:15' } };
  await assert.rejects(adapter.saveSet(historicalInput, 'lb'), /date changed/);
  const historical = await adapter.saveSet({ ...historicalInput, selectedDate: true }, 'lb');
  assert.equal(historical.path, `Rep Journal/Workouts/${date.slice(0, 4)}/${date}-2.json`);
  assert.equal(historical.workout.sets[0].durationSeconds, 75);
  const appended = await adapter.saveSet({ ...historicalInput, selectedDate: true, workoutId: historical.workout.id, setId: adapter.makeSetId() }, 'lb');
  assert.equal(appended.workout.sets.length, 2);

  const noteOnly = {
    date: today.today, workoutId: null, newWorkoutId: adapter.makeSetId(),
    change: { kind: 'notes' as const, original: '', value: 'Today note' },
  };
  const notes = await Promise.all([adapter.editWorkout(noteOnly), adapter.editWorkout(noteOnly)]);
  assert.deepEqual(notes[0], notes[1]);
  assert.equal(notes[0].workout.id, noteOnly.newWorkoutId);
  const historicalNote = await adapter.editWorkout({ ...noteOnly, date, selectedDate: true, newWorkoutId: adapter.makeSetId() });
  assert.equal(historicalNote.path, `Rep Journal/Workouts/${date.slice(0, 4)}/${date}-3.json`);
  assert.equal(historicalNote.workout.notes, noteOnly.change.value);

  const input: ExerciseEditInput = {
    exerciseId: exercise.id, original: exercise,
    values: { name: 'Paused Bench', aliases: ['Paused, wide grip'], measurements: ['reps', 'time'], distanceUnit: 'm',
      tags: [{ group: 'role', name: 'Auxiliary' }], archived: true },
  };
  const renamed = await adapter.saveExercise(input, 'kg');
  assert.equal(renamed.path, exercise.path);
  assert.equal(renamed.id, exercise.id);
  assert.deepEqual(renamed.aliases, ['Paused, wide grip', exercise.name]);
  assert.equal(renamed.archived, true);
  assert.ok((await vault.adapter.read(exercise.path)).endsWith('Private setup cue.\n'));
  await assert.rejects(adapter.saveExercise(input, 'kg'), /changed/);
  const active = await adapter.saveExercise({ ...input, original: renamed, values: { ...input.values, archived: false } }, 'kg');
  assert.equal(active.archived, false);
  adapter.openExerciseNote?.(active);
  assert.deepEqual(opened, [exercise.path]);

  const newExercise = { ...input, exerciseId: adapter.makeSetId(), original: null,
    values: { ...input.values, name: 'Overhead Press', archived: false } };
  const created = await adapter.saveExercise(newExercise, 'lb');
  assert.equal(created.path, 'Rep Journal/Exercises/Overhead Press.md');
  assert.match(await vault.adapter.read(created.path), /## Exercise guides/);
  assert.deepEqual(await adapter.saveExercise(newExercise, 'lb'), created);
  assert.equal((await adapter.loadJournal()).workouts.length, 4);
});

void test('persists exercise notes and hidden workout CSV through a reload and correction', async () => {
  const vault = new MemoryVault();
  const writer = new LedgerRepository(vault);
  const exercise = await writer.saveExercise(details);
  assert.equal(exercise.path, 'Rep Journal/Exercises/Bench press.md');
  assert.match(await vault.adapter.read(exercise.path), /## Exercise guides/);
  const date = '2026-10-01';
  const first: WorkoutSet = {
    id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5,
    load: { mode: 'weight', value: 60, unit: 'kg' }, warmup: false,
  };
  const created = await writer.saveWorkout(date, { kind: 'add', set: first });
  assert.equal(created.path, 'Rep Journal/Workouts/2026/2026-10-01.json');
  assert.equal(await vault.adapter.exists(created.path), false);
  assert.equal(vault.getFileByPath(month(date)), null);
  assert.equal(await vault.adapter.read(month(date)), await singleWorkoutCsv(created));
  const reader = new LedgerRepository(vault);
  const loaded = await reader.read();
  assert.deepEqual(loaded.exercises, [exercise]);
  assert.deepEqual(loaded.workouts, [created]);

  const second = { ...first, id: makeId(), reps: 4 };
  await writer.saveWorkout(date, { kind: 'add', set: second }, created);
  await reader.saveWorkout(date, { kind: 'edit', original: first, set: { ...first, reps: 6 } }, created);
  await assert.rejects(reader.saveWorkout(date, { kind: 'remove', original: first }, created), /changed/);

  await vault.adapter.process(exercise.path, (text) => `${text}\n## Form cue\nKeep elbows under the bar.\n`);
  const renamed = await reader.saveExercise({ ...details, name: 'Barbell bench press' }, exercise);
  assert.equal(renamed.id, exercise.id);
  assert.deepEqual(renamed.aliases, ['Bench', 'Bench press']);
  assert.ok((await vault.adapter.read(exercise.path)).endsWith('## Form cue\nKeep elbows under the bar.\n'));
  const finished = await reader.read();
  assert.equal(finished.exercises[0].name, 'Barbell bench press');
  assert.deepEqual(finished.workouts[0].workout.sets.map((entry) => entry.reps), [6, 4]);
  assert.deepEqual(finished.issues, []);
  const csv = await reader.writeExport('csv', toCsv(finished));
  assert.match(csv, /^Rep Journal\/Exports\/rep-journal-/);
  assert.match(await vault.adapter.read(csv), /Barbell bench press/);
});

void test('concurrent sessions share a month and keep sequential date-based keys and distinct IDs', async () => {
  const vault = new MemoryVault();
  const date = '2026-10-03';
  const sessions = await Promise.all(['First', 'Second', 'Third'].map((value) =>
    new LedgerRepository(vault).saveWorkout(date, { kind: 'notes', original: '', value })));
  assert.deepEqual(sessions.map(({ path }) => path).sort(), [
    'Rep Journal/Workouts/2026/2026-10-03-2.json',
    'Rep Journal/Workouts/2026/2026-10-03-3.json',
    'Rep Journal/Workouts/2026/2026-10-03.json',
  ]);
  assert.equal(new Set(sessions.map(({ workout }) => workout.id)).size, 3);
  const stored = await new LedgerRepository(vault).read();
  assert.deepEqual(stored.issues, []);
  assert.deepEqual(new Map(stored.workouts.map(f => [f.path, f.workout])), new Map(sessions.map(f => [f.path, f.workout])));
  assert.deepEqual((await vault.adapter.list(workoutsRoot)).files.sort(), [month(date), marker]);
});

void test('date-based creation retries when another writer creates the month first', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  const date = '2026-10-03';
  const firstPath = 'Rep Journal/Workouts/2026/2026-10-03.json';
  const otherWorkout = createWorkout(date);
  const create = vault.create.bind(vault);
  vault.create = async (path, text) => {
    if (path === month(date)) await create(path, await singleWorkoutCsv({ path: firstPath, workout: otherWorkout }));
    return create(path, text);
  };
  const saved = await repository.saveWorkout(date, { kind: 'notes', original: '', value: 'New workout' });
  assert.equal(saved.path, 'Rep Journal/Workouts/2026/2026-10-03-2.json');
  const data = await repository.read();
  assert.deepEqual(data.workouts.find(f => f.path === firstPath)?.workout, otherWorkout);
  assert.deepEqual(data.workouts.find(f => f.path === saved.path), saved);
});

void test('first save migrates flat and year sessions and continues above existing suffixes', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  const date = '2026-10-03';
  const legacy = createWorkout(date);
  const legacyPath = `Rep Journal/Workouts/${date}-${legacy.id}.json`;
  await vault.createFolder('Rep Journal');
  await vault.createFolder('Rep Journal/Workouts');
  await vault.create(legacyPath, JSON.stringify(legacy));
  await vault.createFolder('Rep Journal/Workouts/2025');
  const nested = JSON.stringify(createWorkout(date));
  await vault.create('Rep Journal/Workouts/2025/2026-10-03-5.json', nested);
  const later = await repository.saveWorkout(date, { kind: 'notes', original: '', value: 'Later session' });
  assert.equal(later.path, 'Rep Journal/Workouts/2026/2026-10-03-6.json');
  assert.equal(await vault.adapter.read('Rep Journal/Workouts-legacy-v1/2025/2026-10-03-5.json'), nested);
  assert.equal(await vault.adapter.exists(legacyPath), false);
  const edited = await repository.saveWorkout(date, { kind: 'notes', original: '', value: 'Legacy session' }, {
    path: legacyPath, workout: legacy,
  });
  assert.equal(edited.path, legacyPath);
  assert.equal(edited.workout.id, legacy.id);
  assert.equal((await repository.read()).workouts.length, 3);
  assert.equal(await vault.adapter.read(legacyPath.replace('/Workouts/', '/Workouts-legacy-v1/')), JSON.stringify(legacy));
});

void test('starter notes are created on selection and keep one ID when renamed and selected again', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  const before = await repository.read();
  const press = starterExercises(before.exercises).find((entry) => matchesExerciseName(entry, 'Military Press', true));
  assert.ok(press);
  assert.deepEqual(before.exercises, []);
  const initial = await repository.saveStarter(press);
  assert.doesNotMatch(await vault.adapter.read(initial.path), /"equipment"\s*:/);
  const renamed = await repository.saveExercise({ ...initial, name: 'Military Press' }, initial);
  assert.equal(renamed.id, initial.id);
  assert.ok(renamed.aliases.includes('Overhead Press'));
  assert.ok(!renamed.aliases.includes('Military Press'));
  assert.equal((await repository.saveStarter(press)).id, renamed.id);
  assert.deepEqual((await repository.read()).exercises, [renamed]);
});

void test('older bench press notes show starter tags and keep an explicit empty list', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  await vault.createFolder('Rep Journal');
  await vault.createFolder('Rep Journal/Exercises');
  const properties = {
    set_ledger_id: makeId(), set_ledger_schema: 1, exercise_name: 'Bench Press',
    load_mode: 'weight', weight_unit: 'lb',
  };
  await vault.create('Rep Journal/Exercises/Bench Press.md', `---\n${JSON.stringify(properties)}\n---\n`);

  const [exercise] = (await repository.read()).exercises;
  assert.ok(exercise.tags.some(({ group, name }) => group === 'role' && name === 'Main'));
  assert.ok(exercise.tags.some(({ group, name }) => group === 'region' && name === 'Upper Body'));
  await repository.saveExercise({ ...exercise, tags: [] }, exercise);
  assert.deepEqual((await repository.read()).exercises[0].tags, []);
});

void test('tidying an exercise preserves its ID, custom notes and workout references', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  await vault.createFolder('Rep Journal');
  await vault.createFolder('Rep Journal/Exercises');
  const id = makeId();
  const properties = {
    set_ledger_id: id, set_ledger_schema: 1, exercise_name: 'Bench Press',
    load_mode: 'weight', weight_unit: 'lb', sources: ['https://example.org/my-guide'],
  };
  const oldPath = `Rep Journal/Exercises/Bench-Press-${id}.md`;
  const original = `---\n${JSON.stringify(properties)}\n---\n\nMy setup cue.\n`;
  await vault.create(oldPath, original);
  await vault.create('Rep Journal/Exercises/bench press.md', 'An unrelated note.');
  const set: WorkoutSet = { id: makeId(), exerciseId: id, exerciseName: 'Bench Press', reps: 5, warmup: false };
  await repository.saveWorkout('2026-10-01', { kind: 'add', set });
  const rename: Parameters<typeof repository.tidyExerciseNotes>[0] = (file, path) => Promise.resolve(vault.rename(file.path, path));

  assert.deepEqual(await repository.tidyExerciseNotes(rename), { renamed: 1, guidesAdded: 1, issues: [] });
  assert.equal(await vault.adapter.exists(oldPath), false);
  assert.equal(await vault.adapter.read('Rep Journal/Exercises/bench press.md'), 'An unrelated note.');
  const after = await repository.read();
  const [exercise] = after.exercises;
  assert.equal(exercise.path, 'Rep Journal/Exercises/Bench Press (2).md');
  assert.equal(exercise.id, after.workouts[0].workout.sets[0].exerciseId);
  const updated = await vault.adapter.read(exercise.path);
  assert.ok(updated.startsWith(original));
  assert.match(updated, /## Exercise guides[\s\S]*https:\/\/example\.org\/my-guide/);
  assert.deepEqual(await repository.tidyExerciseNotes(rename), { renamed: 0, guidesAdded: 0, issues: [] });
  assert.equal(await vault.adapter.read(exercise.path), updated);
});

void test('automatic CSV updates one hidden file while manual exports save dated copies', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  await vault.createFolder('Rep Journal');
  const exercise = await repository.saveExercise(details);
  const date = '2026-10-01';
  const set: WorkoutSet = {
    id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5,
    load: { mode: 'weight', value: 60, unit: 'kg' }, warmup: false,
  };
  const saved = await repository.saveWorkout(date, { kind: 'add', set });
  await repository.refreshAutomaticCsv();
  const path = 'Rep Journal/Exports/rep-journal.csv';
  assert.equal(vault.getFileByPath(path), null);
  assert.equal(await vault.adapter.read(path), toCsv(await repository.read()));

  let writes = 0;
  const write = vault.adapter.write;
  vault.adapter.write = async (target, text) => {
    writes++;
    await write(target, text);
  };
  await repository.refreshAutomaticCsv();
  assert.equal(writes, 0);

  await repository.saveExercise({ ...details, name: 'Barbell bench press' }, exercise);
  await repository.refreshAutomaticCsv();
  assert.equal(writes, 1);
  const renamedCsv = await vault.adapter.read(path);
  assert.equal(renamedCsv, toCsv(await repository.read()));
  assert.match(renamedCsv, /Barbell bench press/);
  const snapshot = await repository.writeExport('csv', renamedCsv);
  assert.match(snapshot, /^Rep Journal\/Exports\/rep-journal-/);

  await repository.saveWorkout(date, { kind: 'remove', original: set }, saved);
  await repository.refreshAutomaticCsv();
  assert.equal(writes, 2);
  assert.equal(await vault.adapter.read(path), toCsv(await repository.read()));
  assert.doesNotMatch(await vault.adapter.read(path), /Barbell bench press/);
  assert.equal(await vault.adapter.read(snapshot), renamedCsv);
});

void test('automatic CSV serializes overlapping refreshes and can retry a failed write', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  await repository.refreshAutomaticCsv();
  const path = 'Rep Journal/Exports/rep-journal.csv';
  const initial = await vault.adapter.read(path);
  const exercise = await repository.saveExercise(details);
  const date = '2026-10-01';
  const set: WorkoutSet = {
    id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5,
    load: { mode: 'weight', value: 60, unit: 'kg' }, warmup: false,
  };
  const saved = await repository.saveWorkout(date, { kind: 'add', set });
  const write = vault.adapter.write;
  vault.adapter.write = async () => { throw new Error('CSV is locked'); };
  await assert.rejects(repository.refreshAutomaticCsv(), /CSV is locked/);
  assert.equal(await vault.adapter.read(path), initial);
  assert.deepEqual((await repository.read()).workouts, [saved]);

  let signalWrite!: () => void;
  const writing = new Promise<void>((resolve) => { signalWrite = resolve; });
  let resumeWrite!: () => void;
  const paused = new Promise<void>((resolve) => { resumeWrite = resolve; });
  const writes: string[] = [];
  vault.adapter.write = async (target, text) => {
    writes.push(text);
    signalWrite();
    await paused;
    await write(target, text);
  };

  const retry = repository.refreshAutomaticCsv({ reading: repository.read() });
  await writing;
  const edited = { ...set, reps: 6 };
  await repository.saveWorkout(date, { kind: 'edit', original: set, set: edited }, saved);
  const next = repository.refreshAutomaticCsv();
  assert.equal(next, retry);
  assert.equal(writes.length, 1);
  resumeWrite();
  await next;
  assert.equal(writes.length, 2);
  assert.equal(await vault.adapter.read(path), toCsv(await repository.read({ fresh: true })));
  assert.match(writes[1], /,6,"weight",60,"kg",/);
});

void test('native set saves reuse monthly partitions and validate hidden CSV changes before exporting', async () => {
  const vault = new MemoryVault();
  const stats: string[] = [];
  const repository = new LedgerRepository(vault, undefined, async (path) => {
    stats.push(path);
    return vault.diskStat(path);
  });
  const exercise = await repository.saveExercise(details);
  const date = '2026-10-01';
  const set: WorkoutSet = { id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5,
    load: { mode: 'weight', value: 60, unit: 'lb' }, warmup: false };
  const target = await repository.saveWorkout(date, { kind: 'add', set });
  const historical = await repository.saveWorkout('2026-09-30', { kind: 'add', set: { ...set, id: makeId(), reps: 4 } });
  const path = 'Rep Journal/Exports/rep-journal.csv';
  const errors: unknown[] = [];
  const adapter = createObsidianJournalAdapter(vault, repository, {
    vaultKey: 'memory-vault', weightUnit: () => 'lb', reportExportError: (error) => { errors.push(error); }, openExerciseNote: () => undefined,
  });
  const refresh = repository.refreshAutomaticCsv.bind(repository);
  let automatic: Promise<void> | undefined;
  repository.refreshAutomaticCsv = (request) => {
    automatic = refresh(request);
    return automatic;
  };
  const csvUpdate = () => { assert.ok(automatic); return automatic; };
  const reads: string[] = [];
  const read = vault.adapter.read;
  vault.adapter.read = (target) => { reads.push(target); return read(target); };
  const historyMonth = month(historical.workout.date);
  const records = [exercise.path, historyMonth, month(date)].sort();
  const recordReads = () => reads.splice(0).filter((path) => records.includes(path)).sort();
  await adapter.loadJournal(true);
  await csvUpdate();
  assert.deepEqual(recordReads(), records);
  assert.deepEqual(stats.splice(0).sort(), records);
  await adapter.loadJournal();
  assert.deepEqual(recordReads(), []);
  assert.deepEqual(stats.splice(0).sort(), records);
  const saved = await adapter.saveSet({ date, selectedDate: true, workoutId: target.workout.id, exerciseId: exercise.id,
    setId: makeId(), values: { weight: 65, reps: 6 } }, 'lb');
  await csvUpdate();
  // The workout is processed atomically, then the export verifies its committed bytes.
  assert.deepEqual(recordReads(), [month(date)]);
  assert.equal(stats.filter((entry) => entry === historyMonth).length, 2);
  assert.equal(await read(path), toCsv(await repository.read({ fresh: true })));

  const process = vault.adapter.process;
  const historicalWorkout = { ...historical.workout, sets: [{ ...historical.workout.sets[0], reps: 7 }] };
  vault.adapter.process = async (target, transform) => {
    await vault.adapter.write(historyMonth, await singleWorkoutCsv({ path: historical.path, workout: historicalWorkout }));
    return process(target, transform);
  };
  await adapter.editWorkout({ date, workoutId: saved.workout.id, change: { kind: 'notes', original: '', value: 'New note' } });
  await csvUpdate();
  const complete = await read(path);
  assert.equal(complete, toCsv(await repository.read({ fresh: true })));
  assert.match(complete, /,7,"weight",60,"lb",/);

  vault.adapter.process = async (target, transform) => {
    await vault.adapter.write(historyMonth, (await read(historyMonth)).replace(historicalWorkout.sets[0].id, set.id));
    return process(target, transform);
  };
  await adapter.editWorkout({ date, workoutId: saved.workout.id, change: { kind: 'notes', original: 'New note', value: 'Another note' } });
  await assert.rejects(csvUpdate(), /Duplicate set ID/);
  assert.equal(errors.length, 1);
  assert.equal(await read(path), complete);
});

for (const desktop of [true, false]) {
  void test(`${desktop ? 'Desktop' : 'Mobile'} appends with bounded foreground reads and checks synced history`,
    () => checkOpenSessionReads(desktop));
}

void test('an empty native day opens and logs ten sets and a retry without historical or unrelated exercise reads', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  const exercise = await repository.saveExercise(details);
  for (let index = 0; index < 12; index++) await repository.saveExercise({ ...details, name: `Exercise ${index}`, aliases: [] });
  const date = localDate();
  const historical = await repository.saveWorkout('2001-01-01', { kind: 'notes', original: '', value: 'Old workout' });
  const historyMonth = month(historical.workout.date);
  const currentMonth = month(date);
  const filename = `Rep Journal/Workouts/${date.slice(0, 4)}/${date}-day.json`;
  const bodies: string[] = [];
  const metadata: string[] = [];
  const read = vault.adapter.read;
  const process = vault.adapter.process;
  const list = vault.adapter.list;
  const exists = vault.adapter.exists;
  vault.adapter.read = (path) => { bodies.push(path); return read(path); };
  vault.adapter.process = (path, update) => { bodies.push(path); return process(path, update); };
  vault.adapter.list = (path) => { metadata.push(path); return list(path); };
  vault.adapter.exists = (path) => { metadata.push(path); return exists(path); };

  let unlockHistory = () => {};
  const history = new Promise<void>((resolve) => { unlockHistory = resolve; });
  let showPreview = () => {};
  const preview = new Promise<void>((resolve) => { showPreview = resolve; });
  const adapter = createObsidianJournalAdapter(vault, repository, {
    vaultKey: 'native-day', weightUnit: () => 'lb', deferHistoryRead: () => history,
    reportExportError: (error) => assert.fail(String(error)), openExerciseNote: () => undefined,
  });
  let automatic: Promise<void> | undefined;
  const refresh = repository.refreshAutomaticCsv.bind(repository);
  repository.refreshAutomaticCsv = (source) => automatic = refresh(source);
  const loading = adapter.loadJournal(true, (data) => {
    assert.deepEqual(data.workouts, []);
    assert.equal(data.exercises.length, 13);
    assert.ok(!bodies.includes(historyMonth));
    showPreview();
  });
  await preview;
  const input = { date, workoutId: null, dayLog: true, exerciseId: exercise.id, setId: makeDaySetId(date), values: { weight: 85, reps: 5 } };
  let final;
  for (let count = 1; count <= 10; count++) {
    input.setId = makeDaySetId(date);
    bodies.length = metadata.length = 0;
    final = await adapter.saveSet(input, 'lb', true);
    assert.equal(final.path, filename);
    assert.equal(final.workout.sets.length, count);
    assert.deepEqual(bodies, count === 1 ? [exercise.path, marker] : [exercise.path, marker, currentMonth]);
    assert.deepEqual(metadata, [workoutsRoot, workoutsRoot, currentMonth]);
  }
  bodies.length = metadata.length = 0;
  const replay = await adapter.saveSet(input, 'lb', false);
  assert.deepEqual(replay.workout, final?.workout);
  assert.deepEqual(bodies, [exercise.path, marker, currentMonth]);
  assert.deepEqual(metadata, [workoutsRoot, workoutsRoot, currentMonth]);
  await assert.rejects(adapter.saveSet({ ...input, values: { weight: 90, reps: 5 } }, 'lb', false), /already in use/);
  assert.deepEqual((await parseWorkoutCsv(await read(historyMonth)))[0].workout, historical.workout);

  const before = await read(currentMonth);
  await vault.adapter.write(currentMonth, before.replace(',85,lb,', ',86,lb,'));
  const synced = (await adapter.readWorkoutFiles?.(null))?.files.find(f => f.path === filename)?.workout.sets[0]?.load;
  assert.deepEqual(synced, { mode: 'weight', value: 86, unit: 'lb' });
  const saved = await adapter.saveSet({ ...input, setId: makeDaySetId(date) }, 'lb', true);
  assert.deepEqual(saved.workout.sets[0]?.load, synced);
  unlockHistory();
  await loading;
  await saved.checkedRecords;
  await automatic;
  assert.equal(await read('Rep Journal/Exports/rep-journal.csv'), toCsv(await repository.read({ fresh: true })));
});

async function checkOpenSessionReads(desktop: boolean) {
  const vault = new MemoryVault();
  const metadata: string[] = [];
  const repository = new LedgerRepository(vault, undefined, desktop ? async (path) => {
    metadata.push(path);
    return vault.diskStat(path);
  } : undefined);
  const exercise = await repository.saveExercise(details);
  const date = localDate();
  const set: WorkoutSet = { id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5,
    load: { mode: 'weight', value: 70, unit: 'lb' }, warmup: false };
  const historical = await repository.saveWorkout('2001-01-01', { kind: 'add', set });
  const historyMonth = month(historical.workout.date);
  const currentMonth = month(date);
  const target = await repository.saveWorkout(date, { kind: 'notes', original: '', value: 'Gym' });
  const adapter = createObsidianJournalAdapter(vault, repository, {
    deferHistoryRead: () => setImmediate(), vaultKey: 'test-vault', weightUnit: () => 'lb',
    reportExportError: (error) => assert.fail(String(error)), openExerciseNote: () => undefined,
  });
  let automatic: Promise<void> | undefined;
  const refresh = repository.refreshAutomaticCsv.bind(repository);
  repository.refreshAutomaticCsv = (source) => automatic = refresh(source);
  const read = vault.adapter.read;
  const bodies: string[] = [];
  vault.adapter.read = (path) => { bodies.push(path); return read(path); };
  const process = vault.adapter.process;
  vault.adapter.process = (path, update) => { bodies.push(path); return process(path, update); };
  const list = vault.adapter.list;
  vault.adapter.list = (path) => { metadata.push(path); return list(path); };
  const exists = vault.adapter.exists;
  vault.adapter.exists = (path) => { metadata.push(path); return exists(path); };

  await adapter.loadJournal(true, (today) => {
    assert.equal(today.workouts[0]?.workout.id, target.workout.id);
    assert.ok(!bodies.includes(historyMonth));
    assert.ok(!metadata.includes(historyMonth));
  });
  await automatic;
  // An unrelated same-length edit generates no notification in this fixture.
  await vault.adapter.write(historyMonth, (await read(historyMonth)).replace(',70,lb,', ',90,lb,'));
  const input = { date, workoutId: target.workout.id, automaticSession: true, exerciseId: exercise.id,
    setId: makeId(), values: { weight: 80, reps: 5 } };
  for (const weight of [80, 95]) {
    input.setId = makeId();
    input.values.weight = weight;
    bodies.length = metadata.length = 0;
    const saved = await adapter.saveSet(input, 'lb', true);
    assert.deepEqual(bodies, [marker, currentMonth, exercise.path, marker, currentMonth]);
    assert.deepEqual(metadata, [workoutsRoot, workoutsRoot, workoutsRoot, workoutsRoot, currentMonth]);
    assert.ok(saved.checkedRecords);
    const records = await saved.checkedRecords;
    assert.equal(records[saved.workout.id]?.includes(input.setId) ?? false, weight === 95);
    await automatic;
    assert.equal(await read('Rep Journal/Exports/rep-journal.csv'), toCsv(await repository.read({ fresh: true })));
  }
  const retry = await adapter.saveSet(input, 'lb', false);
  assert.equal(retry.workout.sets.length, 2);
  const other = await repository.saveWorkout(date, { kind: 'notes', original: '', value: 'Later session' });
  const next = await adapter.saveSet({ ...input, setId: makeId() }, 'lb', true);
  assert.equal(next.workout.id, other.workout.id);
  assert.ok(next.checkedRecords);
  await automatic;

  bodies.length = metadata.length = 0;
  const pinned = await adapter.saveSet({ ...input, automaticSession: false, setId: makeId() }, 'lb', true);
  assert.equal(pinned.workout.id, target.workout.id);
  assert.deepEqual(bodies, [exercise.path, marker, currentMonth]);
  assert.deepEqual(metadata, [workoutsRoot, workoutsRoot, currentMonth]);
  await automatic;
  assert.equal(await read('Rep Journal/Exports/rep-journal.csv'), toCsv(await repository.read({ fresh: true })));
}

void test('native CSV rereads hidden workouts when the vault cannot prove their revision', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  const exercise = await repository.saveExercise(details);
  const set: WorkoutSet = { id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 8,
    load: { mode: 'weight', value: 60, unit: 'lb' }, warmup: false };
  const historical = await repository.saveWorkout('2026-09-30', { kind: 'add', set });
  const date = '2026-10-01';
  const target = await repository.saveWorkout(date, { kind: 'notes', original: '', value: 'First' });
  const historyMonth = month(historical.workout.date);
  const originalStats = await vault.adapter.stat(historyMonth);
  const stat = vault.adapter.stat;
  vault.adapter.stat = (path) => path === historyMonth ? Promise.resolve(originalStats) : stat(path);

  const adapter = createObsidianJournalAdapter(vault, repository, {
    vaultKey: 'mobile', weightUnit: () => 'lb', reportExportError: (error) => assert.fail(String(error)), openExerciseNote: () => undefined,
  });
  const first = await adapter.loadJournal();
  const second = await adapter.loadJournal();
  assert.equal(first.workouts[0].workout, second.workouts[0].workout);
  await repository.saveWorkout(date, { kind: 'notes', original: 'First', value: 'Edited' }, target);
  const previous = await vault.adapter.read(historyMonth);
  await vault.adapter.write(historyMonth, previous.replace(',8,weight,', ',9,weight,'));
  assert.deepEqual(await vault.adapter.stat(historyMonth), originalStats);
  await repository.refreshAutomaticCsv({ reading: repository.read() });
  const updated = await adapter.loadJournal();
  assert.equal(updated.workouts[0].workout.sets[0].reps, 9);
  const text = await vault.adapter.read('Rep Journal/Exports/rep-journal.csv');
  assert.equal(text, toCsv(await repository.read({ fresh: true })));
  assert.match(text, /,9,"weight",60,"lb",/);
});

void test('failed migration preserves corrupt and duplicate sessions, then retries after repair', async () => {
  const vault = new MemoryVault();
  const repository = new LedgerRepository(vault);
  for (const folder of [journalRoot, workoutsRoot, journalRoot + '/Exports']) await vault.createFolder(folder);
  const csvPath = 'Rep Journal/Exports/rep-journal.csv';
  const completeCsv = 'Previous export\n';
  await vault.create(csvPath, completeCsv);
  const workout = createWorkout('2026-10-01');
  const source = workoutsRoot + '/original.json';
  const duplicate = workoutsRoot + '/duplicate.json';
  const corrupt = workoutsRoot + '/corrupt.json';
  const original = JSON.stringify(workout);
  await vault.create(source, original);
  await vault.create(duplicate, original);
  await vault.create(corrupt, '{');
  const data = await repository.read();
  assert.equal(data.workouts.length, 0);
  assert.ok(data.issues.some((issue) => issue.includes('corrupt.json')));
  assert.throws(() => toJson(data), /could not be read/);
  await assert.rejects(repository.refreshAutomaticCsv(), /could not be read/);
  assert.equal(await vault.adapter.read(corrupt), '{');
  vault.delete(corrupt);
  await assert.rejects(repository.saveWorkout(workout.date, { kind: 'notes', original: '', value: 'Test' }), /Duplicate workout/);
  assert.deepEqual((await vault.adapter.list(workoutsRoot)).files.sort(), [duplicate, source]);
  assert.equal(await vault.adapter.read(source), original);
  assert.equal(await vault.adapter.read(duplicate), original);
  assert.equal(await vault.adapter.read(csvPath), completeCsv);
  vault.delete(duplicate);
  const recovered = await repository.read();
  assert.deepEqual(recovered.issues, []);
  assert.deepEqual(recovered.workouts, [{ path: source, workout }]);
});

void test('an invalid UTF-8 byte in a legacy note blocks migration even when decoded text looks valid', async () => {
  const vault = new MemoryVault();
  await vault.createFolder(journalRoot);
  await vault.createFolder(workoutsRoot);
  const source = workoutsRoot + '/original.json';
  const bytes = new TextEncoder().encode(JSON.stringify({ ...createWorkout('2024-02-29'), notes: '~' }));
  bytes[bytes.indexOf(0x7e)] = 0xff;
  await vault.create(source, new TextDecoder().decode(bytes));
  Object.assign(vault.adapter, {
    readBinary: async (path: string) => path === source ? bytes.buffer : new TextEncoder().encode(await vault.adapter.read(path)).buffer,
  });
  const data = await new LedgerRepository(vault).read();
  assert.match(data.issues.join(' '), /original\.json/);
  assert.deepEqual((await vault.adapter.list(workoutsRoot)).files, [source]);
});

void test('multiple readers resume an interrupted automatic migration once and preserve the hidden original', async () => {
  const vault = new MemoryVault();
  await vault.createFolder(journalRoot);
  await vault.createFolder(workoutsRoot);
  const source = workoutsRoot + '/original.json';
  const backup = journalRoot + '/Workouts-legacy-v1/original.json';
  const workout = { ...createWorkout('2024-02-29'), notes: 'Testing “quoted” UI,\r\n🥇' };
  const bytes = JSON.stringify(workout, null, 2) + '\r\n';
  await vault.create(source, bytes);
  assert.equal(vault.getFileByPath(source), null);
  const repository = new LedgerRepository(vault);
  const create = vault.create.bind(vault);
  const writes: string[] = [];
  let interrupted = false;
  vault.create = async (path, text) => {
    if (path === marker && !interrupted) {
      interrupted = true;
      throw new Error('Failed to commit');
    }
    writes.push(path);
    return create(path, text);
  };
  const failed = await repository.read();
  assert.match(failed.issues.join(' '), /Failed to commit/);
  assert.equal(await vault.adapter.read(source), bytes);
  assert.equal(await vault.adapter.exists(backup), false);
  assert.deepEqual(writes, [month(workout.date)]);
  for (const data of await Promise.all([repository.read(), repository.read(), new LedgerRepository(vault).read()])) {
    assert.deepEqual(data.issues, []);
    assert.deepEqual(data.workouts, [{ path: source, workout }]);
  }
  assert.deepEqual(writes.filter(path => path.startsWith(workoutsRoot + '/')), [month(workout.date), marker]);
  assert.equal(await vault.adapter.exists(source), false);
  assert.equal(await vault.adapter.read(backup), bytes);
  assert.deepEqual((await repository.read()).issues, []);
  assert.equal(writes.filter(path => path === marker).length, 1);
  await vault.create(source, bytes);
  const resynced = await repository.read();
  assert.deepEqual(resynced.issues, []);
  assert.deepEqual(resynced.workouts, [{ path: source, workout }]);
  assert.equal(await vault.adapter.exists(source), false);
  await vault.create(source, JSON.stringify({ ...workout, notes: 'New edit from an older device' }));
  const changed = await repository.read();
  assert.match(changed.issues.join(' '), /differ|Conflicting/);
  assert.equal(await vault.adapter.read(backup), bytes);
  assert.match(await vault.adapter.read(source), /older device/);
  assert.deepEqual((await parseWorkoutCsv(await vault.adapter.read(month(workout.date))))[0].workout, workout);
});

void test('a sync replacement at the archive move survives and blocks automatic retry', async () => {
  const vault = new MemoryVault();
  for (const folder of [journalRoot, workoutsRoot]) await vault.createFolder(folder);
  const source = workoutsRoot + '/original.json';
  const original = JSON.stringify({ ...createWorkout('2024-02-29'), notes: 'before' });
  const incoming = original.replace('before', 'edited');
  await vault.create(source, original);
  const move = vault.adapter.rename;
  vault.adapter.rename = async (from, to) => {
    await vault.adapter.write(from, incoming);
    await move(from, to);
  };
  const repository = new LedgerRepository(vault);
  assert.match((await repository.read()).issues.join(' '), /changed during archival/);
  assert.equal(await vault.adapter.read(source), incoming);
  assert.equal(await vault.adapter.read(journalRoot + '/Workouts-legacy-v1/original.json'), original);
  assert.match((await repository.read()).issues.join(' '), /differ/);
});

void test('an archive synced before the marker cannot initialize a blank journal or replace its export', async () => {
  const vault = new MemoryVault();
  for (const folder of [journalRoot, journalRoot + '/Workouts-legacy-v1', journalRoot + '/Exports']) await vault.createFolder(folder);
  const output = journalRoot + '/Exports/rep-journal.csv';
  await vault.create(output, 'last good export');
  const repository = new LedgerRepository(vault);
  await assert.rejects(repository.refreshAutomaticCsv(), /Conflicting backup/);
  assert.equal(await vault.adapter.exists(marker), false);
  assert.equal(await vault.adapter.read(output), 'last good export');
});

void test('a conflicting archive blocks migration and subsequent writes without overwriting either copy', async () => {
  const vault = new MemoryVault();
  const archive = journalRoot + '/Workouts-legacy-v1';
  for (const folder of [journalRoot, workoutsRoot, archive]) await vault.createFolder(folder);
  const workout = createWorkout('2025-05-06');
  const source = workoutsRoot + '/workout.json';
  const backup = archive + '/workout.json';
  const bytes = JSON.stringify(workout);
  const other = JSON.stringify({ ...workout, notes: 'Keep this version too' });
  await vault.create(source, bytes);
  await vault.create(backup, other);
  const repo = new LedgerRepository(vault);
  assert.match((await repo.read()).issues.join(' '), /Conflicting backup/);
  await assert.rejects(repo.saveWorkout(workout.date, { kind: 'notes', original: '', value: 'Test' }), /Conflicting backup/);
  assert.equal(await vault.adapter.read(source), bytes);
  assert.equal(await vault.adapter.read(backup), other);
});

void test('uses only the configured journal and rejects updates to records from another root', async () => {
  const vault = new MemoryVault();
  const preview = new LedgerRepository(vault, 'Set Ledger');
  const oldExercise = await preview.saveExercise(details);
  const oldWorkout = await preview.saveWorkout('2026-10-01', { kind: 'notes', original: '', value: 'Preview data' });
  assert.deepEqual(await new LedgerRepository(vault).read(), { workouts: [], exercises: [], issues: [] });

  const repository = new LedgerRepository(vault, 'Training/Rep Journal');
  const exercise = await repository.saveExercise(details);
  const workout = await repository.saveWorkout('2025-11-22', { kind: 'notes', original: '', value: 'New entry' });
  await repository.refreshAutomaticCsv();
  assert.equal(exercise.path, 'Training/Rep Journal/Exercises/Bench press.md');
  assert.equal(workout.path, 'Training/Rep Journal/Workouts/2025/2025-11-22.json');
  assert.equal(await vault.adapter.exists('Training/Rep Journal/Exports/rep-journal.csv'), true);
  await assert.rejects(repository.saveWorkout(oldWorkout.workout.date, {
    kind: 'notes', original: 'Preview data', value: 'Updated preview data',
  }, oldWorkout), /outside the workout folder/);
  await assert.rejects(repository.saveExercise(details, oldExercise), /exercise note moved/);
  assert.deepEqual(await repository.read(), { exercises: [exercise], workouts: [workout], issues: [] });
  assert.deepEqual(await preview.read(), { exercises: [oldExercise], workouts: [oldWorkout], issues: [] });
});

void test('parses and validates a vault-relative journal folder', () => {
  assert.equal(parseJournalFolder('{}'), 'Rep Journal');
  assert.equal(parseJournalFolder('{"journalFolder":"Training/Rep Journal"}'), 'Training/Rep Journal');
  assert.equal(normalizeJournalFolder('  Training\\Rep Journal  '), 'Training/Rep Journal');
  for (const path of ['', '/root', 'C:/root', '../root', 'one/../two', 'one/./two', 'one//two', 'one/NUL.txt', 'one/a./two', 'one/a?']) {
    assert.throws(() => normalizeJournalFolder(path), /vault-relative/);
  }
  for (const text of ['{', 'null', '[]', '{"journalFolder":12}']) {
    assert.throws(() => parseJournalFolder(text));
  }
});

for (const desktop of [true, false]) {
  void test(`CSV ${desktop ? 'desktop' : 'mobile'} only rewrites one month, checks external edits and preserves complete exports`, async () => {
    const vault = new MemoryVault();
    const repo = new LedgerRepository(vault, undefined, desktop ? vault.diskStat : undefined);
    const exercise = await repo.saveExercise(details);
    const root = 'Rep Journal/Workouts';
    await vault.createFolder(root);
    await vault.create(root + '/format.rj', '{"version":1,"months":[]}');
    const log = (date: string) => repo.saveDaySet(date, {
      id: makeDaySetId(date), exerciseId: exercise.id, exerciseName: exercise.name,
      reps: 7, warmup: false, load: { mode: 'weight', value: 91.234, unit: 'lb' },
    });
    const old = await log('2023-12-31');
    const december = root + '/2023-12.csv';
    const february = root + '/2024-02.csv';
    const saved = await log('2024-02-29');
    const extra = await repo.saveWorkout('2024-02-29', { kind: 'notes', value: 'Notes,\n零', original: '' });
    const { read, process } = vault.adapter;
    const bodies: string[] = [];
    const writes: string[] = [];
    vault.adapter.read = path => { bodies.push(path); return read(path); };
    vault.adapter.process = (path, update) => { writes.push(path); return process(path, update); };
    const data = await repo.read();
    assert.deepEqual(data.issues, []);
    assert.equal(data.workouts.length, 3);
    assert.deepEqual(data.workouts.find(f => f.path === extra.path), extra);
    bodies.length = 0;
    assert.deepEqual(await repo.read(), data);
    assert.equal(bodies.filter(path => path.endsWith('.csv')).length, desktop ? 0 : 2);
    const bytes = await read(february);
    await vault.adapter.write(february, bytes.replace('91.234', '92.234'));
    const changed = (await repo.read()).workouts.find(file => file.path === saved.path)!;
    assert.deepEqual(changed.workout.sets[0].load, { mode: 'weight', value: 92.234, unit: 'lb' });
    await assert.rejects(repo.saveWorkout('2024-02-29', { kind: 'remove', original: saved.workout.sets[0] }, saved), /changed/);
    writes.length = 0;
    await repo.saveWorkout('2023-12-31', { kind: 'remove', original: old.workout.sets[0] }, old);
    assert.deepEqual(writes, [december]);
    assert.equal(await read(february), bytes.replace('91.234', '92.234'));
    await Promise.all([repo.refreshAutomaticCsv(), repo.refreshAutomaticCsv()]);
    const complete = toCsv(await repo.read({ fresh: true }));
    const output = 'Rep Journal/Exports/rep-journal.csv';
    assert.equal(await read(output), complete);
    await vault.adapter.write(february, bytes.slice(0, -50));
    await assert.rejects(repo.refreshAutomaticCsv(), /could not be read/);
    assert.equal(await read(output), complete);
    await vault.adapter.write(february, bytes);
    await vault.create(root + '/copy.json', JSON.stringify(saved.workout));
    await assert.rejects(log('2024-02-29'), /Conflicting|differ/);
    await assert.rejects(repo.refreshAutomaticCsv(), /Conflicting|differ/);
    assert.equal(await read(output), complete);
  });
}
