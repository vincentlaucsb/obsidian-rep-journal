import assert from 'node:assert/strict';
import { test } from 'node:test';
import Papa from 'papaparse';
import { createCSV } from 'quail-csv';
import { generate } from '../scripts/bench/generate.ts';
import { changeWorkout, equalWorkout, equalWorkoutSet, type WorkoutFile } from '../src/model.ts';
import { csvEngine, csvLoader } from '../src/quail.ts';
import {
  parseLegacyWorkout, parseWorkoutCsv, serializeWorkoutCsv, workoutRows, workoutsFromRows,
} from '../src/workout-csv.ts';

function sample(): WorkoutFile {
  const file = generate(1).workouts[0];
  file.path = '2004/0029, "session".json';
  const w = file.workout;
  w.schemaVersion = 2;
  w.date = '2004-02-29';
  w.notes = '  00012,"yes"\n🏋️\r日本語\r\n\0\ufeff ';
  w.sets[0] = {
    id: w.sets[0].id, exerciseId: w.sets[0].exerciseId, exerciseName: '000,"旧" 🏃',
    warmup: false, reps: 999, load: { value: 0, mode: 'weight', unit: 'kg' },
    loggedAt: '2026-01-01T00:00:00.001Z',
    durationSeconds: 1204, distance: { unit: 'yd', value: 0.30000000000000004 }, elevationGain: { unit: 'm', value: 0 },
    cardio: { zoneSeconds: [0, null, 30, 41.125, Number.MIN_VALUE], moderateMinutes: 0, vigorousMinutes: 1.2e+23 },
  };
  return file;
}

void test('concurrent first loads share one initialization including a rejected attempt and retry', async () => {
  let attempts = 0;
  const load = csvLoader(async () => {
    if (!attempts++) throw new Error('load failed');
    return createCSV();
  });
  const first = load();
  assert.equal(load(), first);
  await assert.rejects(first, /load failed/);
  const engines = await Promise.all(Array.from({ length: 30 }, load));
  assert.ok(engines.every(engine => engine === engines[0]));
  assert.equal(attempts, 2);
});

void test('CSV round trips independent writers, LF, CRLF, BOM, binary, nested values, missing and zero', async () => {
  const file = sample();
  const text = await serializeWorkoutCsv([file]);
  const rows = workoutRows([file]).map(row => row.map(value => String(value ?? '')));
  assert.deepEqual(Papa.parse(text.slice(0, -1), { newline: '\n', delimiter: ',' }).data, rows);
  for (const newline of ['\n', '\r\n']) {
    const independent = Papa.unparse(rows, { newline, quotes: true });
    for (const source of [independent, '\ufeff' + independent, new TextEncoder().encode(independent)]) {
      assert.deepEqual(await parseWorkoutCsv(source), [file]);
    }
  }
  const [parsed] = await parseWorkoutCsv(text);
  const original = file.workout.sets[0];
  assert.ok(equalWorkout(parsed.workout, file.workout));
  assert.ok(equalWorkoutSet(parsed.workout.sets[0], original));
  assert.equal(changeWorkout(parsed.workout, { kind: 'remove', original }).sets.length, 0);
  original.cardio!.moderateMinutes = 2;
  assert.equal(equalWorkout(parsed.workout, file.workout), false);
  assert.throws(() => changeWorkout(parsed.workout, { kind: 'remove', original }), /changed/);
});

void test('owned fields preserve historical names, embedded BOMs and split surrogate pairs', async () => {
  const file = sample();
  file.workout.notes = '\ufeff' + 'x'.repeat(4094) + '🏃\n' + 'y'.repeat(4095) + '🏋️';
  const [set] = file.workout.sets;
  for (const [i, exerciseName] of ['\ufeffOld name for exercise', '🏋️ Former name', set.exerciseName].entries()) {
    file.workout.sets.push({ ...set, id: makeTestId(i), exerciseName });
  }
  const rows = workoutRows([file]).map(row => row.map(value => String(value ?? '')));
  assert.deepEqual(await parseWorkoutCsv(await serializeWorkoutCsv([file])), [file]);
  rows[1][7] = '9007199254740991';
  assert.throws(() => workoutsFromRows(rows), /Invalid set count/);

  function makeTestId(i: number) {
    return '00000000-0000-4000-8000-00000000000' + i;
  }
});

void test('many mixed workouts across WASM batches, large fields, repeated reads and memory growth', async () => {
  const files = generate(20000).workouts;
  for (const file of files) file.path = file.path.replace('Rep Journal/Workouts/', '');
  const short = await serializeWorkoutCsv(files);
  files[0].workout.notes = ' 🏃✔️,"\r\n'.repeat(250000);
  const large = await serializeWorkoutCsv([...files].reverse());
  assert.deepEqual(await parseWorkoutCsv(large), files);
  assert.equal(await serializeWorkoutCsv(files), large);
  files[0].workout.notes = generate(20000).workouts[0].workout.notes;
  assert.deepEqual(await parseWorkoutCsv(short), files);
  assert.deepEqual(await parseWorkoutCsv(await serializeWorkoutCsv([])), []);
});

void test('CSV rejects truncated, corrupted, conflicting and unsupported rows', async () => {
  const text = await serializeWorkoutCsv([sample()]);
  const csv = await csvEngine();
  const rows = csv.parse(text);
  assert.throws(() => workoutsFromRows(rows.slice(0, -1)));
  assert.throws(() => workoutsFromRows([rows[0], rows[1], rows[3]]));
  for (const [i, column, value] of [
    [0, 'record_v1', 'record_v2'], [1, 'schema_version', '3'], [1, 'set_id', 'stray'], [1, 'set_count', '0'],
    [1, 'path', '../unsafe.json'], [2, 'path', 'extra'], [2, 'workout_id', 'missing'], [2, 'warmup', 'true'],
    [2, 'logged_at', 'yesterday'], [2, 'load_mode', 'bodyweight'], [2, 'load_unit', ''],
    [2, 'reps', ' 1'], [2, 'elevation_gain_value', ''], [2, 'elevation_gain_unit', ''],
    [2, 'zone_1_seconds', '0x1'], [2, 'vigorous_minutes', '1e-900'], [3, 'set_count', '2'],
  ] as const) {
    const changed = structuredClone(rows);
    changed[i][rows[0].indexOf(column)] = value;
    assert.throws(() => workoutsFromRows(changed), column);
  }
  const future = rows.map(row => [...row, 'future']);
  await assert.rejects(parseWorkoutCsv(csv.unparse(future)), /schema/);
  await assert.rejects(parseWorkoutCsv(text + '"unfinished'));
  await assert.rejects(parseWorkoutCsv(new Uint8Array([0xff])));
  assert.deepEqual(await parseWorkoutCsv(text), [sample()]);
  for (const suffix of ['', '-day', '-2']) {
    const path = '2004/2004-03-01' + suffix + '.json';
    await assert.rejects(serializeWorkoutCsv([{ ...sample(), path }]), /Rename the legacy file/);
    const renamed = structuredClone(rows);
    renamed[1][2] = path;
    assert.throws(() => workoutsFromRows(renamed), /reserved path/);
  }
  const duplicate = sample();
  await assert.rejects(serializeWorkoutCsv([sample(), duplicate]), /Duplicate workout path/);
  duplicate.path = 'second.json';
  await assert.rejects(serializeWorkoutCsv([sample(), duplicate]), /Duplicate workout ID/);
  duplicate.workout.id = duplicate.workout.sets[0].exerciseId;
  await assert.rejects(serializeWorkoutCsv([sample(), duplicate]), /Duplicate set ID/);
});

void test('legacy migration fails closed for unsupported fields and unrepresentable text', async () => {
  const { workout } = sample();
  assert.deepEqual(parseLegacyWorkout(JSON.stringify(workout)), workout);
  const replaceDistance = (number: string) => JSON.stringify(workout).replace('0.30000000000000004', number);
  assert.throws(() => parseLegacyWorkout(replaceDistance('9007199254740993')), /precision/);
  assert.throws(() => parseLegacyWorkout(replaceDistance('0.100000000000000001')), /precision/);
  assert.deepEqual(parseLegacyWorkout(replaceDistance('3.00000000000000040e-1')), workout);
  const negativeZero = parseLegacyWorkout(JSON.stringify(workout).replace('"moderateMinutes":0', '"moderateMinutes":-0'));
  const zeroFile = { path: 'zero.json', workout: negativeZero };
  assert.deepEqual(await parseWorkoutCsv(await serializeWorkoutCsv([zeroFile])), [zeroFile]);
  assert.throws(() => parseLegacyWorkout('{"notes":"original",' + JSON.stringify(workout).slice(1)), /Duplicate JSON/);
  const set = workout.sets[0];
  const bad = { unknown: 0 };
  for (const invalid of [
    { ...workout, ...bad }, { ...workout, notes: '\ud800' },
    ...[{ ...set, ...bad }, { ...set, load: { mode: 'bodyweight', value: 1 } },
      { ...set, distance: { ...set.distance, ...bad } }, { ...set, elevationGain: { ...set.elevationGain, ...bad } },
      { ...set, cardio: { ...set.cardio, ...bad } }].map(entry => ({ ...workout, sets: [entry] })),
  ]) {
    assert.throws(() => parseLegacyWorkout(JSON.stringify(invalid)));
    await assert.rejects(serializeWorkoutCsv([{ path: 'x.json', workout: invalid } as WorkoutFile]));
  }
});
