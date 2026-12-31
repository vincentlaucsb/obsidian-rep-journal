import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type SetCardio, type Workout, type WorkoutSet } from '../src/model.ts';
import { starterExercises } from '../src/catalog.ts';
import { currentWeekReport, weeklyCardio, weeklyCardioReport } from '../src/weekly-cardio.ts';

function workout(date: string, ...sets: Partial<WorkoutSet>[]): Workout {
  return {
    schemaVersion: 2, date, id: 'workout', notes: '', createdAt: date + 'T12:00:00.000Z',
    sets: sets.map((set, i) => ({ id: String(i), exerciseId: 'run', exerciseName: 'Run', warmup: false, ...set })),
  };
}

void test('weekly cardio sums source precision, counts distinct sessions and keeps zone time separate from intensity', () => {
  const first: SetCardio = { zoneSeconds: [0, 60.5, null, null, null], moderateMinutes: 5, vigorousMinutes: 2 };
  const second: SetCardio = { zoneSeconds: [0, 30.25, null, 5, null], moderateMinutes: 3, vigorousMinutes: 0 };
  const days = [workout('2027-01-01', { cardio: first }, { cardio: second }),
    workout('2027-01-01', { reps: 8 }), workout('2027-01-03', { durationSeconds: 300 }),
    workout('2027-01-04'), workout('2026-12-27', { cardio: first })];
  assert.deepEqual(weeklyCardio(days, '2027-01-05', '2027-01-03'), {
    week: '2026-12-28', weeks: ['2027-01-04', '2026-12-28', '2026-12-21'], workouts: 3, workoutDays: 2,
    sets: 4, cardioSessions: 2, zoneSessions: 1, zoneSeconds: [0, 90.75, null, 5, null], moderateMinutes: 8,
    vigorousMinutes: 2, intensityMinutes: 12, intensitySessions: 1,
  });
});

void test('Today looks up only Monday through Sunday, including across a year boundary', () => {
  const today = '2027-01-01';
  const workouts = ['2026-12-27', '2026-12-28', today, today, '2027-01-03', '2027-01-04']
    .map(date => ({ path: date, workout: workout(date, { cardio: { moderateMinutes: 2, vigorousMinutes: 1 } }) }));
  const ledger = { exercises: [], issues: ['partial'], workouts };
  const dates: string[] = [];
  const card = currentWeekReport(ledger, today, date => {
    dates.push(date);
    return workouts.filter(file => file.workout.date === date).map(file => file.workout);
  });
  assert.deepEqual(dates, ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', today, '2027-01-02', '2027-01-03']);
  assert.deepEqual(card, { ...weeklyCardioReport(ledger, today), weeks: ['2026-12-28'] });
});

void test('unknown intensity components stay unscored and an explicitly recorded zero survives', () => {
  const date = '2026-12-01';
  const days = [workout(date, { cardio: { moderateMinutes: 3 } }, { cardio: { vigorousMinutes: 2 } })];
  assert.equal(weeklyCardio(days, date).intensityMinutes, null);
  days.push(workout(date, { cardio: { moderateMinutes: 0, vigorousMinutes: 0, zoneSeconds: [0, 0, 0, 0, 0] } }));
  const summary = weeklyCardio(days, date);
  assert.equal(summary.intensityMinutes, 0);
  assert.equal(summary.intensitySessions, 1);
  assert.equal(summary.zoneSessions, 1);
  assert.deepEqual(summary.zoneSeconds, [0, 0, 0, 0, 0]);
});

void test('known strength and mobility exercises do not inflate cardio coverage', () => {
  const catalog = starterExercises([]);
  const days = ['Running', 'Plank', 'Walking Lunge', 'Hip Flexor Stretch'].map(name => {
    const exercise = catalog.find(ex => ex.name === name);
    assert.ok(exercise, name);
    return workout('2026-12-01', { exerciseId: exercise.id, durationSeconds: 600 });
  });
  assert.equal(weeklyCardio(days, '2026-12-01', undefined, catalog).cardioSessions, 1);
});
