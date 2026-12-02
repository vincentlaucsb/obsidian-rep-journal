import assert from 'node:assert/strict';
import { test } from 'node:test';
import { weeklyVolume } from '../src/analytics.ts';
import type { WorkoutSet } from '../src/model.ts';

const set: WorkoutSet = { id: 'set', exerciseId: 'exercise', exerciseName: 'Exercise', reps: 5, warmup: false };

void test('weekly volume combines sessions on Monday-start weeks and counts only recorded lifted weight', () => {
  const history = [
    { date: '2024-01-15', sets: [{ ...set, load: { mode: 'bodyweight' } }] },
    { date: '2024-01-01', sets: [{ ...set, load: { mode: 'assistance', value: 10, unit: 'kg' } }] },
    { date: '2023-12-31', sets: [
      { ...set, warmup: true, load: { mode: 'weight', value: 10, unit: 'kg' } }, set,
    ] },
    { date: '2023-12-25', sets: [
      { ...set, reps: 3, load: { mode: 'added', value: 10, unit: 'lb' } },
      { ...set, reps: undefined, load: { mode: 'weight', value: 100, unit: 'kg' } },
    ] },
  ] satisfies Array<{ date: string; sets: WorkoutSet[] }>;
  assert.deepEqual(weeklyVolume(history, 'kg'), [
    { date: '2023-12-25', sets: 4, reps: 13, weight: 50 + 10 * 0.45359237 * 3 },
    { date: '2024-01-01', sets: 1, reps: 5, weight: 0 },
    { date: '2024-01-08', sets: 0, reps: 0, weight: 0 },
    { date: '2024-01-15', sets: 1, reps: 5, weight: 0 },
  ]);
});

void test('weekly volume returns up to twelve weeks ending at the last recorded week', () => {
  assert.deepEqual(weeklyVolume([], 'lb'), []);
  const weeks = weeklyVolume([
    { date: '2022-01-03', sets: [set] },
    { date: '2024-01-16', sets: [set] },
  ], 'lb');
  assert.equal(weeks.length, 12);
  assert.deepEqual(weeks[0], { date: '2023-10-30', sets: 0, reps: 0, weight: 0 });
  assert.deepEqual(weeks.at(-1), { date: '2024-01-15', sets: 1, reps: 5, weight: 0 });
});
