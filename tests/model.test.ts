import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WorkoutNoteDrafts } from '../standalone/drafts.ts';
import { WorkoutDays, setsOnDay } from '../standalone/workout-days.ts';
import { exerciseHistory, estimatedMax, progressExercises, strengthTrend } from '../src/analytics.ts';
import { matchesExerciseName, matchesTags, starterExercises } from '../src/catalog.ts';
import { toCsv, toJson, workoutContext, type ContextOptions } from '../src/exports.ts';
import { automaticWorkout, latestWorkout, readLogSetInput } from '../src/journal-workflow.ts';
import {
  changeWorkout, createWorkout, describeSet, exerciseFrontmatter, isDate, makeDaySetId, makeId, parseDuration, parseWorkout,
  isTimestamp, readExercise, SCHEMA_VERSION, setMeasurements, tagKey,
  type ExerciseNote, type LedgerData, type Workout, type WorkoutSet,
} from '../src/model.ts';

const exercise: ExerciseNote = {
  id: makeId(), name: 'Bench press', aliases: ['Bench'], equipment: 'Barbell', loadMode: 'weight',
  unit: 'lb', archived: false, path: 'Rep Journal/Exercises/Bench.md',
  measurements: ['weight', 'reps'], distanceUnit: 'm', tags: [{ group: 'muscles', name: 'Chest' }],
};

void test('timestamp validation agrees with canonical ISO round trips at calendar and clock boundaries', () => {
  function check(value: string) {
    const date = new Date(value);
    assert.equal(isTimestamp(value), Number.isFinite(date.getTime()) && date.toISOString() === value, value);
  }
  for (const year of ['0000', '1900', '2000', '2024', '2025', '9999', '+010000', '-000001']) {
    for (let m = 0; m <= 13; m++) {
      for (let d = 0; d <= 32; d++) {
        check(year + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0') + 'T23:59:59.999Z');
      }
    }
  }
  for (const time of ['00:00:00.000Z', '24:00:00.000Z', '12:60:00.000Z', '12:00:60.000Z', '01:02:03.00Z', '01:02:03.000+00:00']) {
    check('2024-02-28T' + time);
  }
});

void test('rejects a daily save retried against a different date', () => {
  const date = '2026-12-04';
  const input = { dayLog: true, date, selectedDate: true, workoutId: null, setId: makeDaySetId(date), exerciseId: exercise.id, values: { reps: 5 } };
  assert.equal(readLogSetInput(input, '2026-12-05').setId, input.setId);
  assert.throws(() => readLogSetInput({ ...input, date: '2026-12-05' }, '2026-12-05'), /does not belong to the selected date/);
});

void test('a date interleaves timed sets across source files and keeps their owners after edits', () => {
  const date = '2026-12-04';
  const first = createWorkout(date);
  const second = createWorkout(date);
  first.sets = [set({ loggedAt: date + 'T08:00:00.000Z' }), set({ loggedAt: date + 'T15:00:00.000Z' })];
  second.sets = [set({ loggedAt: date + 'T13:00:00.000Z' }), set({})];
  const days = new WorkoutDays([{ path: 'first.json', workout: first }, { path: 'second.json', workout: second }]);
  assert.deepEqual(setsOnDay(days.on(date)).map(({ workout, set }) => [workout.id, set.id]), [
    [first.id, first.sets[0].id], [second.id, second.sets[0].id], [second.id, second.sets[1].id], [first.id, first.sets[1].id],
  ]);
  days.update({ path: 'second.json', workout: { ...second, sets: [] } });
  assert.equal(days.previous('2026-12-05', exercise.id), date);
  days.update({ path: 'first.json', workout: { ...first, sets: [] } });
  assert.equal(days.previous('2026-12-05', exercise.id), undefined);
  assert.equal(days.next('2026-12-03'), date);
});

function set(overrides: Partial<WorkoutSet> = {}): WorkoutSet {
  return {
    id: makeId(), exerciseId: exercise.id, exerciseName: exercise.name, reps: 5,
    load: { mode: 'weight', value: 135, unit: 'lb' }, warmup: false, ...overrides,
  };
}

function workout(date: string, sets: WorkoutSet[] = [], notes = ''): Workout {
  return { ...createWorkout(date), sets, notes };
}

function data(workouts: Workout[]): LedgerData {
  return { exercises: [exercise], workouts: workouts.map((entry) => ({ workout: entry, path: `${entry.id}.json` })), issues: [] };
}

const contextOptions: ContextOptions = {
  from: '2026-10-01', to: '2026-10-31', goal: 'Build strength', equipment: 'Barbell', daysPerWeek: 3, includeNotes: false,
};

void test('validates calendar dates', () => {
  assert.equal(isDate('2024-02-29'), true);
  assert.equal(isDate('2025-02-29'), false);
  assert.equal(isDate('2026-11-31'), false);
  assert.equal(isDate('0000-01-01'), false);
});

void test('workout records retain order and reject corrupt, duplicate, or unsupported sets', () => {
  const entry = workout('2026-10-01', [set(), set({ load: { mode: 'bodyweight' } })], 'Some notes');
  assert.deepEqual(parseWorkout(JSON.stringify(entry)), entry);
  assert.throws(() => parseWorkout(JSON.stringify({ ...entry, schemaVersion: 999 })), /Unsupported/);
  assert.throws(() => parseWorkout(JSON.stringify({ ...entry, sets: [entry.sets[0], entry.sets[0]] })), /Invalid/);
  assert.throws(() => parseWorkout(JSON.stringify({ ...entry, sets: [set({ reps: 1.5 })] })), /Invalid/);
  assert.throws(() => parseWorkout(JSON.stringify({ ...entry, sets: [set({ load: { mode: 'assistance', value: 0, unit: 'lb' } })] })), /Invalid/);
});

void test('automatic sessions expire after an hour without a logged set', () => {
  const date = '2026-10-01';
  const loggedAt = `${date}T12:10:00.000Z`;
  const earlier = { ...workout(date, [set()]), createdAt: `${date}T09:00:00.000Z` };
  const latest = { ...workout(date, [set({ loggedAt })]), createdAt: `${date}T12:00:00.000Z` };
  const edit = changeWorkout(latest, { kind: 'edit', original: latest.sets[0], set: { ...latest.sets[0], reps: 6, loggedAt: undefined } });
  const noted = changeWorkout(edit, { kind: 'notes', original: '', value: 'Added a note' });
  assert.equal(noted.sets[0].loggedAt, loggedAt);
  assert.deepEqual(parseWorkout(JSON.stringify(noted)), noted);
  assert.throws(() => parseWorkout(JSON.stringify({ ...noted, sets: [set({ loggedAt: date })] })), /Invalid/);
  assert.equal(automaticWorkout([noted, earlier], date, new Date(`${date}T13:09:59.999Z`)), noted);
  assert.equal(automaticWorkout([noted, earlier], date, new Date(`${date}T13:10:00.000Z`)), undefined);
  assert.equal(automaticWorkout([earlier], date, new Date(`${date}T13:10:00.000Z`)), earlier);
});

void test('automatic session selection uses recorded start times and limits a preferred session to ties', () => {
  const date = '2026-10-01';
  const firstLoggedAt = `${date}T11:00:00.000Z`;
  const imported = { ...workout(date, [set({ loggedAt: firstLoggedAt })]), createdAt: `${date}T14:00:00.000Z` };
  const now = new Date(`${date}T13:00:00.000Z`);
  assert.equal(automaticWorkout([imported], date, now), undefined);

  const resumed = { ...workout(date, [set({ loggedAt: now.toISOString() })]), createdAt: now.toISOString() };
  assert.equal(automaticWorkout([resumed, imported], date, now, imported.id), resumed);
  assert.deepEqual(exerciseHistory([imported, resumed], exercise.id).map(({ workout }) => workout.id), [resumed.id, imported.id]);
  const manuallyAppended = { ...imported, sets: [...imported.sets, set({ loggedAt: now.toISOString() })] };
  assert.equal(latestWorkout([resumed, manuallyAppended], date, manuallyAppended.id), resumed);

  const sameStart = { ...resumed, createdAt: firstLoggedAt };
  assert.equal(latestWorkout([sameStart, imported], date), imported);
  assert.equal(latestWorkout([sameStart, imported], date, sameStart.id), sameStart);
  assert.equal(automaticWorkout([imported, sameStart], date, now, sameStart.id), sameStart);
});

void test('mixed-format workouts keep legacy units and accept independent measurements', () => {
  const earlier = set({ load: { mode: 'assistance', value: 40, unit: 'lb' }, warmup: true });
  const previous = parseWorkout(JSON.stringify(workout('2026-10-01', [earlier])));
  const durationDistance = set({ reps: undefined, load: undefined, durationSeconds: 245, distance: { value: 500, unit: 'm' } });
  const carry = set({ reps: undefined, load: { mode: 'weight', value: 15, unit: 'kg' }, distance: { value: 50, unit: 'yd' } });
  const lunge = set({ load: undefined, distance: { value: 15, unit: 'm' } });
  let session = previous;
  for (const entry of [durationDistance, carry, lunge]) session = changeWorkout(session, { kind: 'add', set: entry });
  const saved = parseWorkout(JSON.stringify(session));
  assert.equal(previous.schemaVersion, 1);
  assert.equal(saved.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(saved.sets[0], earlier);
  assert.deepEqual(saved.sets.slice(1).map(setMeasurements), [['time', 'distance'], ['weight', 'distance'], ['reps', 'distance']]);
  assert.equal(describeSet(saved.sets[1]), '4:05 · 500 m');
  assert.equal(estimatedMax(saved.sets[0], 'kg'), null);
  assert.equal(estimatedMax(saved.sets[2], 'kg'), null);
  assert.throws(() => parseWorkout(JSON.stringify({ ...saved, schemaVersion: 1 })), /Invalid/);
  assert.throws(() => changeWorkout(saved, { kind: 'add', set: { ...durationDistance, distance: { value: 0, unit: 'm' } } }), /measurements/);
  assert.equal(parseDuration('1:05:02'), 3902);
  assert.equal(parseDuration('45'), 45);
  assert.ok(Number.isNaN(parseDuration('1:60')));
});

void test('edits retain unrelated sets and stale edits or notes are rejected', () => {
  const first = set({ warmup: true });
  const second = set();
  const original = workout('2026-10-01', [first]);
  const withSecond = changeWorkout(original, { kind: 'add', set: second });
  const edited = changeWorkout(withSecond, { kind: 'edit', original: first, set: { ...first, reps: 6 } });
  assert.equal(edited.sets[0].reps, 6);
  assert.equal(edited.sets[0].warmup, true);
  assert.equal(edited.sets[1], second);
  assert.throws(() => changeWorkout(edited, { kind: 'remove', original: first }), /changed/);
  assert.equal(changeWorkout(edited, { kind: 'remove', original: second }).sets.length, 1);
  const withNotes = changeWorkout(edited, { kind: 'notes', original: '', value: 'New notes' });
  assert.throws(() => changeWorkout(withNotes, { kind: 'notes', original: '', value: 'Stale draft' }), /changed/);
});

void test('unsaved notes remain attached to their session and follow the first logged set', () => {
  const drafts = new WorkoutNoteDrafts();
  const date = '2026-10-01';
  const a = makeId();
  const b = makeId();
  const draft = { original: '', value: 'Finish with a lighter set' };
  drafts.save(date, null, draft);
  drafts.associate(date, a);
  assert.deepEqual(drafts.get(date, a), draft);
  assert.equal(drafts.get(date, b), undefined);
  assert.equal(drafts.get(date, null), undefined);
  drafts.save(date, a, { original: draft.value, value: draft.value });
  assert.equal(drafts.get(date, a), undefined);
});

void test('editing exercise properties preserves the ID used by historical sets', () => {
  const renamed = readExercise(exerciseFrontmatter({ ...exercise, name: 'Barbell bench press', archived: true }));
  assert.equal(renamed?.id, exercise.id);
  assert.equal(renamed?.name, 'Barbell bench press');
  assert.equal(renamed?.archived, true);
  assert.equal(exerciseHistory([workout('2026-10-01', [set()])], exercise.id).length, 1);
});

void test('legacy exercise notes get sensible defaults and their starter aliases resolve to one ID', () => {
  const properties = exerciseFrontmatter(exercise);
  delete properties.exercise_measurements;
  delete properties.exercise_tags;
  delete properties.distance_unit;
  const old = readExercise({ ...properties, load_mode: 'assistance' });
  assert.deepEqual(old?.measurements, ['weight', 'reps']);
  assert.equal(old?.loadMode, 'assistance');
  assert.deepEqual(old?.tags, []);
  assert.throws(() => readExercise({ ...properties, exercise_tags: ['regionX'] }), /tag/);

  const starters = starterExercises([exercise]);
  assert.ok(!starters.some((entry) => entry.name === 'Bench Press'));
  const press = starters.find((entry) => entry.name === 'Overhead Press');
  assert.ok(press);
  for (const alias of ['military  press', ' Overhead Press ', 'SHOULDER PRESS', 'OHP']) {
    assert.deepEqual(starters.filter((entry) => matchesExerciseName(entry, alias, true)).map(({ id }) => id), [press.id]);
  }
  const upper = tagKey({ group: 'region', name: 'Upper Body' });
  const push = tagKey({ group: 'movement', name: 'Push' });
  const auxiliary = tagKey({ group: 'role', name: 'Auxiliary' });
  assert.ok(matchesTags(press, new Set([upper, push])));
  assert.ok(!matchesTags(press, new Set([upper, auxiliary])));
});

void test('history keeps exercises whose Markdown notes are temporarily absent', () => {
  const old = workout('2026-10-01', [set({ exerciseName: 'Old name' })]);
  const recent = workout('2026-10-02', [set({ exerciseName: 'Last recorded name' })]);
  const ledger = { ...data([recent, old]), exercises: [] };
  assert.equal(progressExercises(ledger)[0].name, 'Last recorded name');
  assert.equal(progressExercises(ledger)[0].missingNote, true);
  assert.equal(exerciseHistory([old, recent], progressExercises(ledger)[0].id).length, 2);
});

void test('1RM uses one best eligible set per session and converts to the selected unit', () => {
  const single = set({ reps: 1, load: { mode: 'weight', value: 200, unit: 'lb' } });
  assert.equal(estimatedMax(single, 'lb'), 200);
  assert.ok(Math.abs((estimatedMax(single, 'kg') ?? 0) - 90.718474) < 0.000001);
  const five = set({ reps: 5, load: { mode: 'weight', value: 200, unit: 'lb' } });
  const excluded = [
    set({ reps: 0 }), set({ reps: 2.5 }), set({ reps: 11 }),
    set({ load: { mode: 'assistance', value: 30, unit: 'lb' } }),
    set({ load: { mode: 'added', value: 45, unit: 'lb' } }), set({ load: { mode: 'bodyweight' } }),
  ];
  for (const entry of excluded) assert.equal(estimatedMax(entry, 'lb'), null);
  const lighter = set({ warmup: true, reps: 10, load: { mode: 'weight', value: 70, unit: 'lb' } });
  const heavier = set({ warmup: true, reps: 10, load: { mode: 'weight', value: 140, unit: 'lb' } });
  const history = exerciseHistory([
    workout('2026-10-03', [lighter, heavier]),
    workout('2026-10-02', [single, five, ...excluded]),
    workout('2026-10-01', excluded),
  ], exercise.id);
  const points = strengthTrend(history, 'lb');
  assert.equal(points.length, 2);
  assert.equal(points[0].set.id, five.id);
  const epley = 200 * (1 + 5 / 30);
  const brzycki = 200 * 36 / (37 - 5);
  assert.deepEqual(points[0].formulas, { epley, brzycki });
  assert.equal(points[0].value, (epley + brzycki) / 2);
  assert.equal(points[1].set.id, heavier.id);
  assert.ok(Math.abs(points[1].value - 186.66667) < 0.00001);
});

void test('strength trend compares unrounded means and keeps formulas from the winning set', () => {
  const six = set({ reps: 6, load: { mode: 'weight', value: 100, unit: 'kg' } });
  const two = set({ reps: 2, load: { mode: 'weight', value: 112.69, unit: 'kg' } });
  const single = set({ reps: 1, load: { mode: 'weight', value: 117.5, unit: 'kg' } });
  const history = exerciseHistory([
    workout('2026-10-02', [single]),
    workout('2026-10-01', [two, six]),
  ], exercise.id);
  const [estimate, lifted] = strengthTrend(history, 'kg');
  const epley = 100 * (1 + 6 / 30);
  const brzycki = 100 * 36 / (37 - 6);
  assert.ok(112.69 * (1 + 2 / 30) > epley);
  assert.ok(112.69 * 36 / (37 - 2) < brzycki);
  assert.equal(estimatedMax(two, 'kg')?.toFixed(1), estimate.value.toFixed(1));
  assert.ok((estimatedMax(two, 'kg') ?? 0) < estimate.value);
  assert.equal(estimate.set, six);
  assert.deepEqual(estimate.formulas, { epley, brzycki });
  assert.equal(estimate.value, (epley + brzycki) / 2);
  assert.equal(lifted.value, 117.5);
  assert.equal(lifted.formulas, undefined);
});

void test('CSV has one ordered set per row and protects spreadsheet formulas; JSON preserves exact records', () => {
  const quote = set({ exerciseName: 'Bench, "pause"', warmup: true });
  const bodyweight = set({ load: { mode: 'bodyweight' } });
  const record = workout('2026-10-01', [quote, bodyweight], 'Preserved notes');
  const ledger = data([record]);
  ledger.exercises[0] = { ...exercise, name: '=1+1, "quoted"' };
  const [header, first, second, end] = toCsv(ledger).split('\r\n');
  assert.match(header, /set_id,set_order,exercise_id/);
  assert.match(header, /,warmup,duration_seconds,distance_value,distance_unit,elevation_gain_value,elevation_gain_unit$/);
  assert.ok(first.includes(`"${quote.id}",1,`));
  assert.ok(first.includes(`"'=1+1, ""quoted"""`));
  assert.ok(first.endsWith(',true,,,,,'));
  assert.ok(second.endsWith('"bodyweight",,,false,,,,,'));
  assert.equal(end, '');
  const snapshot: unknown = JSON.parse(toJson(ledger));
  const { path, ...exportedExercise } = ledger.exercises[0];
  assert.deepEqual(snapshot, {
    schemaVersion: SCHEMA_VERSION,
    exercises: [{ ...exportedExercise, notePath: path }],
    workouts: [record],
  });
});

void test('cardio display uses preferred units and exports preserve the recorded values', () => {
  const cardio: ExerciseNote = { ...exercise, measurements: ['time', 'distance', 'elevationGain'],
    distanceUnit: 'mi', elevationUnit: 'ft' };
  const stored = set({ load: undefined, reps: undefined, durationSeconds: 621,
    distance: { value: 2167.876, unit: 'm' }, elevationGain: { value: 123.456, unit: 'm' } });
  const record = changeWorkout(createWorkout('2026-10-01'), {
    kind: 'add', set: stored,
  });
  assert.equal(describeSet(stored, cardio), '10:21 · 1.35 mi · 405 ft elevation gain');
  assert.equal(describeSet(stored), '10:21 · 2167.876 m · 123.456 m elevation gain');
  assert.equal(describeSet(stored, readExercise({ ...exerciseFrontmatter(cardio), distance_unit: null, elevation_unit: null }) ?? undefined),
    describeSet(stored));
  assert.deepEqual(setMeasurements(stored), ['time', 'distance', 'elevationGain']);
  const ledger = data([record]);
  ledger.exercises = [cardio];
  const [, row] = toCsv(ledger).split('\r\n');
  assert.ok(row.endsWith(',,,,,false,621,2167.876,"m",123.456,"m"'));
  const exported: unknown = JSON.parse(toJson(ledger));
  assert.partialDeepStrictEqual(exported, { workouts: [{ sets: [{
    distance: { value: 2167.876, unit: 'm' }, elevationGain: { value: 123.456, unit: 'm' },
  }] }] });
  const context = workoutContext(ledger, contextOptions);
  assert.match(context, /"durationSeconds": 621/);
  assert.match(context, /"distance": \{\s+"value": 2167\.876,\s+"unit": "m"/);
  assert.match(context, /"elevationGain": \{\s+"value": 123\.456,\s+"unit": "m"/);
  assert.doesNotMatch(context, /latestEstimated1RM/);
});

void test('complete exports reject partially unreadable or duplicate data', () => {
  const ledger = { ...data([workout('2026-10-01', [set()])]), issues: ['Broken.json: Unsupported workout schema.'] };
  assert.throws(() => toCsv(ledger), /Broken\.json/);
  assert.throws(() => toJson(ledger), /Broken\.json/);
  assert.throws(() => workoutContext(ledger, contextOptions), /Broken\.json/);
});

void test('context includes every logged set in range and never copies extra stored load fields', () => {
  const inRange = workout('2026-10-31', [set(), set({ warmup: true })], 'Opt-in note');
  const [first, warmup] = inRange.sets;
  const modified = parseWorkout(JSON.stringify({
    ...inRange, sets: [{ ...first, load: { ...first.load, privateText: 'Unexpected load note' } }, warmup],
  }));
  const older = workout('2026-09-30', [set()], 'Older note');
  const ledger = data([older, modified]);
  const context = workoutContext(ledger, contextOptions);
  assert.ok(context.includes(first.id));
  assert.ok(context.includes(warmup.id));
  assert.match(context, /"loggedSets": 2/);
  assert.ok(context.includes('latestEstimated1RM'));
  for (const unexpected of [older.id, 'workingSets', 'Opt-in note', 'Older note', 'Unexpected load note']) {
    assert.ok(!context.includes(unexpected));
  }
  assert.ok(workoutContext(ledger, { ...contextOptions, includeNotes: true }).includes('Opt-in note'));
});
