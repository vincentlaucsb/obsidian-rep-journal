import assert from 'node:assert/strict';
import fs, { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import timers from 'node:timers/promises';
import { stringify } from 'yaml';
import { readImportVault, readMonthlyVault, writeAutomaticCsv } from '../scripts/import-vault.ts';
import { ensureMonthly } from '../scripts/migrate.ts';
import { startStandalone } from '../scripts/standalone-server.ts';
import { editStandaloneWorkout, listStandalonePlans, refreshStandaloneCsv, saveStandaloneSet, type StandaloneVault } from '../scripts/standalone-vault.ts';
import { automaticCsvLockTarget, withDesktopAutomaticCsvLock } from '../src/desktop-journal-settings.ts';
import { toCsv } from '../src/exports.ts';
import { journalSettingsFile } from '../src/journal-paths.ts';
import { changeWorkout, createWorkout, exerciseFrontmatter, localDate, makeDaySetId, makeId, type LedgerData, type WorkoutFile, type WorkoutSet } from '../src/model.ts';
import { PlanPickerRepository } from '../src/repo/plan-repository.ts';
import { LedgerRecordCache } from '../src/repo/record-cache.ts';
import { serializeWorkoutCsv } from '../src/workout-csv.ts';

const folder = 'Training/Strength';
const exercise = { id: makeId(), name: 'Bench Press', aliases: ['Bench'], equipment: '', loadMode: 'weight', unit: 'lb', archived: false } as const;

async function testVault(context: TestContext) {
  const temporaryBase = resolve(tmpdir());
  const root = await mkdtemp(join(temporaryBase, 'rep-journal-standalone-vault-'));
  context.after(async () => {
    assert.equal(dirname(resolve(root)), temporaryBase);
    assert.match(basename(root), /^rep-journal-standalone-vault-/);
    await rm(root, { recursive: true, force: true });
  });
  const exercisePath = join(root, folder, 'Exercises', 'Bench Press.md');
  await mkdir(dirname(exercisePath), { recursive: true });
  const writeExercise = (archived: boolean) => writeFile(exercisePath,
    `---\n${stringify(exerciseFrontmatter({ ...exercise, aliases: [...exercise.aliases], archived }))}---\n`);
  await writeExercise(false);
  await writeFile(join(root, journalSettingsFile), JSON.stringify({ journalFolder: folder }));
  return { root, writeExercise };
}

for (const fileHistory of [false, true]) void test('standalone opens an empty day and commits while history and the shared CSV lock are held, capture ' + fileHistory, { timeout: 12000 }, async (context) => {
  const { root } = await testVault(context);
  await writeFile(join(root, journalSettingsFile), JSON.stringify({ journalFolder: folder, fileHistory }));
  const chosen = `${folder}/Exercises/Bench Press.md`;
  for (let index = 0; index < 12; index++) {
    const note = { ...exercise, id: makeId(), name: `Exercise ${index}`, aliases: [] };
    await writeFile(join(root, folder, 'Exercises', `${note.name}.md`), `---\n${stringify(exerciseFrontmatter(note))}---\n`);
  }
  const date = localDate();
  const historicalDirectory = `${folder}/Workouts/2001`;
  const historicalPath = `${folder}/Workouts/2001-01.csv`;
  const marker = `${folder}/Workouts/format.rj`;
  const currentPath = `${folder}/Workouts/${date.slice(0, 7)}.csv`;
  const dayPath = `${folder}/Workouts/${date.slice(0, 4)}/${date}-day.json`;
  const historical = changeWorkout(createWorkout('2001-01-01'), { kind: 'add', set: {
    id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5, load: { mode: 'weight', value: 75, unit: 'lb' }, warmup: false,
  } });
  await mkdir(join(root, historicalDirectory), { recursive: true });
  await writeFile(join(root, historicalDirectory, '2001-01-01.json'), JSON.stringify(historical));
  const csvPath = join(root, folder, 'Exports/rep-journal.csv');
  const previous = await readImportVault(root, folder);
  await writeAutomaticCsv(previous);

  function gate() {
    let open = () => {};
    const promise = new Promise<void>((resolve) => { open = resolve; });
    return { open, promise };
  }
  const enteredHistory = gate();
  const releaseHistory = gate();
  const enteredOtherHost = gate();
  const releaseOtherHost = gate();
  const otherHost = withDesktopAutomaticCsvLock(fs, join(root, automaticCsvLockTarget), timers.setTimeout, async () => {
    enteredOtherHost.open();
    await releaseOtherHost.promise;
    await writeAutomaticCsv(previous);
  });
  await enteredOtherHost.promise;
  const { server, origin } = await startStandalone(root, 0);
  const previousMonth = await readFile(join(root, historicalPath), 'utf8');
  const bodies: string[] = [];
  const metadata: string[] = [];
  const normalized = (path: unknown) => String(path).replace(/\\/g, '/');
  const actualRead = readFile;
  const reads = context.mock.method(fs, 'readFile', new Proxy(readFile, { apply(target, receiver, args: Parameters<typeof readFile>) {
    const path = normalized(args[0]);
    if (!path.endsWith('.tmp') && (path.includes('/Exercises/') || path.includes('/Workouts/'))) bodies.push(path);
    if (path.endsWith(`/${historicalPath}`)) {
      enteredHistory.open();
      return releaseHistory.promise.then(() => Reflect.apply(target, receiver, args));
    }
    return Reflect.apply(target, receiver, args);
  } }));
  const stats = context.mock.method(fs, 'lstat', new Proxy(lstat, { apply(target, receiver, args: Parameters<typeof lstat>) {
    metadata.push(normalized(args[0]));
    return Reflect.apply(target, receiver, args);
  } }));
  const lists = context.mock.method(fs, 'readdir', new Proxy(readdir, { apply(target, receiver, args: Parameters<typeof readdir>) {
    const path = normalized(args[0]);
    metadata.push(path);
    return Reflect.apply(target, receiver, args);
  } }));
  syncBuiltinESMExports();
  try {
    assert.equal(await actualRead(join(root, folder, 'Workouts-legacy-v1/2001/2001-01-01.json'), 'utf8'), JSON.stringify(historical));
    const fullJournal = fetch(`${origin}/api/journal`, { signal: AbortSignal.timeout(6000) });
    void fullJournal.catch(() => undefined);
    await enteredHistory.promise;
    const readDay = async () => {
      const response = await fetch(`${origin}/api/journal/today`, { signal: AbortSignal.timeout(2000) });
      assert.equal(response.status, 200);
      return response.json() as Promise<LedgerData>;
    };
    const preview = await readDay();
    assert.equal(preview.exercises.length, 13);
    assert.deepEqual(preview.workouts, []);
    const post = (route: string, body: unknown) => fetch(`${origin}/api/${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body), signal: AbortSignal.timeout(2500),
    });
    const input = { date, workoutId: null, dayLog: true, exerciseId: exercise.id, setId: makeDaySetId(date), values: { weight: 80, reps: 5 } };
    let last: WorkoutFile | undefined;
    let firstMetadata = 0;
    for (let count = 1; count <= 10; count++) {
      input.setId = makeDaySetId(date);
      bodies.length = metadata.length = 0;
      const response = await post('sets', input);
      assert.equal(response.status, 200, response.ok ? undefined : await response.text());
      last = await response.json() as WorkoutFile;
      assert.equal(last.path, dayPath);
      assert.equal(last.workout.sets.length, count);
      const paths = bodies.map((path) => path.slice(path.lastIndexOf(`/${folder}/`) + 1));
      if (fileHistory) {
        assert.deepEqual([...new Set(paths.filter(p => !p.includes('/.history/')))], [chosen, marker, currentPath]);
        assert.ok(paths.includes(currentPath.replace('/Workouts/', '/.history/Workouts/').replace('.csv', '.zip')));
      } else assert.deepEqual(paths, count === 1 ? [chosen, marker] : [chosen, marker, currentPath]);
      assert.ok(metadata.every((path) => !path.endsWith(historicalPath) && (!path.includes('/Exercises/') || path.endsWith(`/${chosen}`))));
      if (count === 1) firstMetadata = metadata.length;
      // Antivirus can delay archive replacement on Windows. Every sharing retry
      // rechecks the target, so only the plain writer has a fixed syscall count.
      if (count === 10 && !fileHistory) assert.equal(metadata.length, firstMetadata);
    }
    const replies = await Promise.all([post('sets', input), post('sets', input)]);
    for (const reply of replies) {
      assert.equal(reply.status, 200);
      assert.deepEqual(await reply.json(), last);
    }
    assert.equal((await post('sets', { ...input, values: { weight: 90, reps: 5 } })).status, 400);
    assert.deepEqual((await readDay()).workouts, [last]);
    assert.equal(await actualRead(csvPath, 'utf8'), toCsv(previous.data));
    releaseHistory.open();
    assert.equal((await fullJournal).status, 200);
    releaseOtherHost.open();
    await otherHost;
    const expected = toCsv((await readImportVault(root, folder)).data);
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await actualRead(csvPath, 'utf8') === expected) break;
      await timers.setTimeout(25);
    }
    assert.equal(await actualRead(csvPath, 'utf8'), expected);

    await writeFile(join(root, historicalPath), '{');
    const newSet = await post('sets', { ...input, setId: makeDaySetId(date) });
    assert.equal(newSet.status, 200);
    assert.equal((await post('exports', { format: 'automatic-csv' })).status, 400);
    assert.equal(await actualRead(csvPath, 'utf8'), expected);
    await writeFile(join(root, historicalPath), previousMonth.replace(',75,lb,', ',95,lb,'));
    assert.equal((await post('exports', { format: 'automatic-csv' })).status, 200);
    assert.equal(await actualRead(csvPath, 'utf8'), toCsv((await readImportVault(root, folder)).data));
  } finally {
    releaseHistory.open();
    releaseOtherHost.open();
    await otherHost;
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    reads.mock.restore();
    stats.mock.restore();
    lists.mock.restore();
    syncBuiltinESMExports();
  }
});

void test('standalone plan picker reads only changed or previously unavailable candidates', async (context) => {
  const { root, writeExercise } = await testVault(context);
  await mkdir(join(root, 'Templates'));
  await mkdir(join(root, folder, 'Plans/2024'), { recursive: true });
  const template = 'Templates/Strength.md';
  const unrelated = 'Templates/Ordinary.md';
  const dated = `${folder}/Plans/2024/2024-01-02.md`;
  const markdown = '# First\n\n## Main\n\n### Bench\n';
  await writeFile(join(root, template), markdown);
  await writeFile(join(root, unrelated), '# Meetings\n');
  await writeFile(join(root, dated), '# Missing sections\n');
  const repository = new PlanPickerRepository(folder);
  const planRead = repository.read.bind(repository);
  const reads: string[] = [];
  let failed = false;
  repository.read = (paths, exercises, inspect) => planRead(paths, exercises, async (path) => {
    const file = await inspect(path);
    if (!file) return;
    return {
      revision: file.revision,
      async read() {
        reads.push(path);
        if (path === template && !failed) {
          failed = true;
          throw new Error('Temporary read failure');
        }
        return file.read();
      },
    };
  });
  const list = () => listStandalonePlans(root, folder, repository);
  const datedChoice = { path: dated, title: '2024-01-02' };
  assert.deepEqual(await list(), [datedChoice]);
  assert.deepEqual(reads.splice(0).sort(), [dated, template, unrelated].sort());
  assert.deepEqual(await list(), [datedChoice, { path: template, title: 'First' }]);
  assert.deepEqual(reads.splice(0), [template]);
  assert.deepEqual(await list(), [datedChoice, { path: template, title: 'First' }]);
  assert.equal(reads.length, 0);

  await writeFile(join(root, template), markdown.replace('First', 'Other'));
  assert.deepEqual(await list(), [datedChoice, { path: template, title: 'Other' }]);
  assert.deepEqual(reads.splice(0), [template]);
  await writeExercise(true);
  assert.deepEqual(await list(), [datedChoice]);
  assert.equal(reads.splice(0).includes(unrelated), false);
  await writeExercise(false);
  const moved = 'Templates/New name.md';
  await rename(join(root, template), join(root, moved));
  assert.deepEqual(await list(), [datedChoice, { path: moved, title: 'Other' }]);
  await rm(join(root, moved));
  assert.deepEqual(await list(), [datedChoice]);
  assert.deepEqual(reads.filter((path) => path === unrelated), []);
});

void test('standalone workout changes revalidate monthly CSV under the export lock after outside edits', async (context) => {
  const { root, writeExercise } = await testVault(context);
  const date = '2026-10-01';
  const set: WorkoutSet = { id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5,
    load: { mode: 'weight', value: 60, unit: 'lb' }, warmup: false };
  const historical = changeWorkout(createWorkout('2026-09-30'), { kind: 'add', set });
  const historicalPath = join(root, folder, 'Workouts/2026-09.csv');
  const csvPath = join(root, folder, 'Exports/rep-journal.csv');
  await ensureMonthly(root, folder);
  const month = (reps: number) => serializeWorkoutCsv([{ path: '2026-09-30.json', workout: { ...historical, sets: [{ ...set, reps }] } }]);
  await writeFile(historicalPath, await month(5));
  const records = new LedgerRecordCache();
  let reads = 0;
  let outside: (() => Promise<void>) | undefined;
  const store: StandaloneVault = {
    root, records,
    async read() {
      reads++;
      const vault = await readMonthlyVault(root, folder, records);
      const change = outside;
      outside = undefined;
      await change?.();
      return vault;
    },
  };
  const errors: string[] = [];
  const report = (error?: string) => { if (error) errors.push(error); };
  const saved = await saveStandaloneSet(store, {
    date, selectedDate: true, workoutId: null, exerciseId: exercise.id, setId: makeId(), values: { weight: 65, reps: 6 },
  }, 'lb', report);
  assert.equal(reads, 2);
  assert.equal(await readFile(csvPath, 'utf8'), toCsv((await readImportVault(root, folder)).data));

  const edit = (original: string, value: string) => editStandaloneWorkout(store, {
    date, workoutId: saved.workout.id, change: { kind: 'notes', original, value },
  }, date, report);
  await edit('', 'First');
  assert.equal(reads, 4);
  outside = async () => writeFile(historicalPath, await month(7));
  await edit('First', 'Second');
  assert.equal(reads, 6);
  assert.deepEqual(errors, []);
  const complete = await readFile(csvPath, 'utf8');
  assert.match(complete, /,7,"weight",60,"lb",/);
  assert.equal(complete, toCsv((await readImportVault(root, folder)).data));

  const corrupt = join(root, folder, 'Workouts/2025-05.csv');
  outside = () => writeFile(corrupt, '{');
  await edit('Second', 'Third');
  assert.equal(reads, 8);
  assert.match(errors[0], /2025-05\.csv/);
  assert.equal(await readFile(csvPath, 'utf8'), complete);
  await rm(corrupt);
  await writeExercise(true);
  await refreshStandaloneCsv(store);
  assert.equal(reads, 9);
  assert.equal(await readFile(csvPath, 'utf8'), toCsv((await readImportVault(root, folder)).data));
});

void test('standalone replacement retries sharing errors and checks the original bytes again', async (context) => {
  const { root } = await testVault(context);
  const date = '2026-10-01';
  const set: WorkoutSet = { id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5,
    load: { mode: 'weight', value: 60, unit: 'lb' }, warmup: false };
  const workout = changeWorkout(createWorkout(date), { kind: 'add', set });
  const path = join(root, folder, 'Workouts', '2026-10.csv');
  await ensureMonthly(root, folder);
  await writeFile(path, await serializeWorkoutCsv([{ path: `${date}.json`, workout }]));
  const store = { root, read: () => readMonthlyVault(root, folder) };
  await refreshStandaloneCsv(store);
  const workoutPath = await realpath(path);
  const csvPath = await realpath(join(root, folder, 'Exports', 'rep-journal.csv'));
  const edit = (original: WorkoutSet, reps: number) => editStandaloneWorkout(store, {
    date, workoutId: workout.id, change: { kind: 'edit', original, values: { weight: 60, reps } },
  }, date, (error) => assert.equal(error, undefined));

  const sharingError = Object.assign(new Error('File is open in another process'), { code: 'EPERM' });
  const actualRename = rename;
  const attempts = new Map<string, number>();
  let onRename: typeof rename = async (source, target) => {
    const file = await realpath(String(target));
    const count = attempts.get(file) ?? 0;
    attempts.set(file, count + 1);
    if (count === 0) throw sharingError;
    return actualRename(source, target);
  };
  const mockRename: typeof rename = (source, target) =>
    String(target).includes('.history') ? actualRename(source, target) : onRename(source, target);
  const renameMock = context.mock.method(fs, 'rename', mockRename);
  const workingRenames = () => renameMock.mock.calls.filter(call => !String(call.arguments[1]).includes('.history')).length;
  syncBuiltinESMExports();
  try {
    const saved = await edit(set, 6);
    assert.ok((attempts.get(workoutPath) ?? 0) >= 2);
    assert.ok((attempts.get(csvPath) ?? 0) >= 2);
    assert.equal(saved.workout.sets[0].reps, 6);
    const csv = await readFile(csvPath, 'utf8');
    assert.equal(csv, toCsv((await readImportVault(root, folder)).data));

    const retryDelays: number[] = [];
    context.mock.method(timers, 'setTimeout', (delay: number) => {
      retryDelays.push(delay);
      return Promise.resolve();
    });
    syncBuiltinESMExports();
    const outside = { ...workout, sets: [{ ...set, reps: 7 }] };
    const outsideText = await serializeWorkoutCsv([{ path: `${date}.json`, workout: outside }]);
    onRename = async (_source, target) => {
      await writeFile(target, outsideText);
      throw sharingError;
    };
    renameMock.mock.resetCalls();
    await assert.rejects(edit(saved.workout.sets[0], 8), /changed/);
    assert.equal(workingRenames(), 1);
    assert.equal(await readFile(workoutPath, 'utf8'), outsideText);

    onRename = () => Promise.reject(sharingError);
    renameMock.mock.resetCalls();
    retryDelays.length = 0;
    await assert.rejects(edit(outside.sets[0], 8), (error) => error === sharingError);
    assert.equal(workingRenames(), 8);
    assert.equal(retryDelays.reduce((total, delay) => total + delay, 0), 2060);
    assert.equal(await readFile(workoutPath, 'utf8'), outsideText);
    assert.equal(await readFile(csvPath, 'utf8'), csv);
    assert.deepEqual((await readdir(dirname(workoutPath))).sort(), [basename(workoutPath), 'format.rj']);
    assert.deepEqual(await readdir(dirname(csvPath)), [basename(csvPath)]);
  } finally {
    context.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

void test('CSV serializes competing day saves and preserves the automatic export on missing or conflicting files', async context => {
  const { root } = await testVault(context);
  const dir = join(root, folder, 'Workouts');
  await mkdir(dir);
  const marker = join(dir, 'format.rj');
  await writeFile(marker, '{"version":1,"months":[]}');
  const store = { root, folder, read: () => readImportVault(root, folder) };
  const date = localDate();
  const requests = Array.from({ length: 5 }, (_, i) => ({
    exerciseId: exercise.id, date, workoutId: null, dayLog: true,
    setId: makeDaySetId(date), values: { weight: 70.5027 + i, reps: i + 1 },
  }));
  const errors: string[] = [];
  const save = (input: typeof requests[number]) => saveStandaloneSet(store, input, 'lb', error => { if (error) errors.push(error); });
  await Promise.all([...requests, requests[0]].map(save));
  await refreshStandaloneCsv(store);
  assert.deepEqual(errors, []);
  const { data } = await store.read();
  assert.deepEqual(data.issues, []);
  assert.equal(data.workouts.length, 1);
  const { workout } = data.workouts[0];
  assert.deepEqual(workout.sets.map(s => s.id).sort(), requests.map(r => r.setId).sort());
  for (const request of requests) {
    const set = workout.sets.find(s => s.id === request.setId)!;
    assert.equal(set.reps, request.values.reps);
    assert.deepEqual(set.load, { mode: 'weight', value: request.values.weight, unit: 'lb' });
  }
  const csv = join(root, folder, 'Exports/rep-journal.csv');
  assert.equal(await readFile(csv, 'utf8'), toCsv(data));
  const original = workout.sets[1];
  await editStandaloneWorkout(store, { date, workoutId: workout.id, change: { kind: 'remove', original } }, date, error => assert.ifError(error));
  const expected = toCsv((await store.read()).data);
  await refreshStandaloneCsv(store);
  assert.equal(await readFile(csv, 'utf8'), expected);
  const path = join(dir, date.slice(0, 7) + '.csv');
  await writeFile(marker, JSON.stringify({ version: 1, months: [date.slice(0, 7)] }));
  await rename(path, path + '.missing');
  await assert.rejects(refreshStandaloneCsv(store), /Missing migrated partition/);
  await assert.rejects(save(requests[0]), /Missing migrated partition/);
  await rename(path + '.missing', path);
  await writeFile(join(dir, 'copied.json'), JSON.stringify(workout));
  await assert.rejects(refreshStandaloneCsv(store), /Conflicting file/);
  assert.equal(await readFile(csv, 'utf8'), expected);
});
