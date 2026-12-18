import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generate } from '../scripts/bench/generate.ts';
import { exactRepRecords } from '../src/analytics.ts';
import { exerciseProgress } from '../src/journal-workflow.ts';
import { compareWorkouts, type Workout } from '../src/model.ts';
import { ProgressIndex } from '../src/progress-index.ts';
import { strengthChartRange } from '../standalone/strength-chart.ts';
import { WorkoutDays } from '../standalone/workout-days.ts';

void test('a replacement at the same day path retires the prior workout ID during a save', () => {
  const data = generate(2);
  const days = new WorkoutDays(data.workouts);
  const index = new ProgressIndex(data);
  const replacement = structuredClone(days.files[0]);
  const exercise = replacement.workout.sets[0].exerciseId;
  const originalId = index.report(exercise, 'lb').sessions[0].id;
  replacement.workout.id = 'replacement';
  replacement.workout.sets.length = 1;
  replacement.workout.sets[0].id = 'new';
  const previous = days.update(replacement);
  assert.equal(previous?.id, originalId);
  index.update(replacement.workout, previous?.id);
  assert.deepEqual(index.report(exercise, 'lb'), exerciseProgress({ ...data, workouts: days.files }, exercise, 'lb'));
});

void test('separated runs in a superset stay in recorded order after reindexing', () => {
  const data = generate(8);
  const file = data.workouts[0];
  const [a, b] = data.exercises;
  for (const [i, exercise] of [a, a, b, a, b, b, a, a].entries()) {
    file.workout.sets[i] = { ...file.workout.sets[i], exerciseId: exercise.id, exerciseName: exercise.name, reps: i + 1 };
  }
  const index = new ProgressIndex(data);
  for (let pass = 0; pass < 2; pass++) {
    for (const { id } of [a, b]) {
      const result = index.report(id, 'lb');
      assert.equal(result.sessions.length, 1);
      assert.deepEqual(result, exerciseProgress(data, id, 'lb'));
    }
    file.workout = { ...file.workout, sets: [...file.workout.sets].reverse() };
    index.update(file.workout);
  }
});

void test('cached reports agree with a fresh ledger for every exercise and every date range', () => {
  const data = generate(3000);
  // Missing notes must pick the newest name and units, even for mixed records.
  data.exercises.splice(1, 2);
  const index = new ProgressIndex(data);
  for (const system of ['imperial', 'metric'] as const) {
    const unit = system === 'metric' ? 'kg' : 'lb';
    const catalog = index.report(null, unit, system);
    assert.deepEqual(catalog, exerciseProgress(data, null, unit, system));
    for (const { id } of catalog.exercises) {
      const result = index.report(id, unit, system);
      assert.deepEqual(result, exerciseProgress(data, id, unit, system));
      assert.equal(index.report(id, unit, system).sessions, result.sessions);
      const today = data.workouts.at(-1)!.workout.date;
      for (const range of ['1W', '1M', '3M', '6M', '1Y', 'Max'] as const) {
        const { start, end, points } = strengthChartRange(result.trend, today, range);
        assert.deepEqual(points, result.trend.filter(({ date }) => start <= Date.parse(date) && Date.parse(date) <= end));
      }
    }
  }
});

void test('replace historical workouts, delete records, add same-day sessions and edit exercise notes', () => {
  const data = generate(1000);
  const index = new ProgressIndex(data);
  const ids = data.exercises.slice(0, 8).map(({ id }) => id);
  const commit = (workout: Workout) => {
    const file = data.workouts.find(file => file.workout.id === workout.id);
    if (file) file.workout = workout;
    else data.workouts.push({ path: workout.id, workout });
    data.workouts.sort((a, b) => compareWorkouts(a.workout, b.workout));
    index.update(workout);
  };
  let seed = 395;
  const random = (size: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % size;
  };
  for (let i = 0; i < 60; ++i) {
    const workout = structuredClone(data.workouts[random(data.workouts.length)].workout);
    if (i % 7 === 0) {
      workout.id = 'new-' + i;
      workout.sets = [];
    } else if (i % 3 === 0) workout.sets.splice(random(workout.sets.length || 1), 4);
    else {
      workout.sets.unshift({
        id: 'set-' + i, exerciseId: ids[random(3)], exerciseName: 'Yesterday', reps: random(5) + 1,
        warmup: false, load: { value: random(350) + 1.235, mode: 'weight', unit: i % 2 ? 'lb' : 'kg' },
      });
    }
    commit(workout);
    if (i % 9 === 0) {
      data.exercises[0] = { ...data.exercises[0], name: 'New ' + i, archived: i % 2 === 0, weightUnit: i % 2 ? 'lb' : 'kg' };
      index.replaceExercises(data.exercises);
    }
    const records = exactRepRecords(data.workouts.map(({ workout }) => workout));
    for (const id of ids) {
      const result = index.report(id, 'lb', 'imperial');
      assert.deepEqual(result, exerciseProgress(data, id, 'lb', 'imperial'));
      for (const session of result.sessions) {
        const earned = [...(records.get(session.id) ?? [])].filter(set => set.exerciseId === id);
        assert.deepEqual(Object.values(session.personalRecordReps ?? {}), earned.map(set => set.reps));
      }
    }
  }
});

void test('unchanged queries never rescan the ledger or recompute unrelated exercise reports', () => {
  const data = generate(1000);
  const id = data.exercises[0].id;
  const index = new ProgressIndex(data);
  const cached = index.report(id, 'lb');
  const another = data.workouts.find(({ workout }) =>
    workout.sets.every(set => set.exerciseId !== id) &&
    data.workouts.every(other => other.workout === workout || other.workout.date !== workout.date))!;
  Object.defineProperty(data, 'workouts', { get() { throw new Error('Read ledger again'); } });
  index.update({ ...another.workout, sets: [] });
  assert.equal(index.report(id, 'lb').sessions, cached.sessions);
  assert.equal(index.report(id, 'lb').trend, cached.trend);
  assert.equal(index.report(id, 'lb').weeklyVolume, cached.weeklyVolume);
});
