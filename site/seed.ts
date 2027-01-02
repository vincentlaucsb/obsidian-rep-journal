import { starterExercises } from '../src/catalog.ts';
import { toCsv } from '../src/exports.ts';
import { dayWorkoutPath, journalFolder as root } from '../src/journal-paths.ts';
import { changeWorkout, createWorkout, localDate, makeId, type WorkoutSet } from '../src/model.ts';
import { formatPath, updateMonth } from '../src/repo/partitions.ts';
import { splitExpectation } from '../src/training-split.ts';
import { parseWorkoutPlan } from '../src/workout-plan.ts';
import { automaticPath, ledger, monthWriter, splits, writeExercise, type Vault } from './vault.ts';

export async function seed(now = new Date(), random = Math.random, id = makeId): Promise<Vault> {
  const vault: Vault = { files: {}, measurementSystem: 'imperial', restTimerEnabled: true };
  const catalog = starterExercises([]).filter(e => !['Walking Lunge', 'Hip Flexor Stretch', 'Farmer’s Carry'].includes(e.name))
    .map(e => writeExercise(vault, e));
  const exercises = new Map(catalog.map(e => [e.name, e]));
  vault.files[formatPath(root)] = JSON.stringify({ version: 1, months: [] });
  for (let ago = 89; ago >= 0; ago--) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ago, 8);
    const date = localDate(day);
    const slot = (7 - ago % 7) % 7;
    if (slot === 2 || slot === 6) continue;
    let workout = { ...createWorkout(date), id: id(), createdAt: day.toISOString() };
    function add(name: string, values: Partial<WorkoutSet>) {
      const exercise = exercises.get(name)!;
      workout = changeWorkout(workout, { kind: 'add', set: {
        id: id(), exerciseId: exercise.id, exerciseName: name, warmup: false, ...values,
      } });
    }
    function lift(name: string, weight: number, reps: number, count = 3) {
      for (let i = 0; i < count; i++) add(name, { reps, load: { mode: 'weight', value: weight, unit: 'lb' } });
    }
    // Four weeks at the same working weight before the last increase.
    const step = Math.min(4, Math.floor((89 - ago) / 12)) + Number(ago < 21);
    if (slot === 0 || slot === 3) {
      lift('Bench Press', 110 + step * 5, 8, ago ? 3 : 1);
      if (ago) {
        lift('Overhead Press', 55 + step * 5, 6);
        lift('Face Pull', 30 + step * 5, 12 + Math.floor(random() * 4));
        if (slot === 3) lift('Dumbbell Curl', 20, 10, 2);
      }
    } else if (slot === 5) {
      add('Running', { distance: { value: 5, unit: 'km' }, durationSeconds: 1800 + Math.floor(random() * 120),
        cardio: { zoneSeconds: [120, 900, 600, 180, 0], moderateMinutes: 15, vigorousMinutes: 13 } });
    } else {
      lift('Barbell Squat', 145 + step * 5, 5);
      lift('Romanian Deadlift', 115 + step * 5, 8);
      add('Plank', { durationSeconds: 45 + step * 5 });
    }
    if (ago === 0) workout.notes = 'One set in. Two more on the bench, then shoulders.';
    else if (ago % 4 === 0) workout.notes = slot === 5 ? 'Easy loop by the river.' :
      ['Kept two reps in reserve.', 'Short on time, skipped accessories.', 'Longer rests helped.'][Math.floor(random() * 3)];
    await updateMonth(root, date, monthWriter(vault), files => files.push({ path: dayWorkoutPath(root, date), workout }));
  }
  const upper = root + '/Plans/Upper body.md';
  const lower = root + '/Plans/Lower body.md';
  vault.files[upper] = '# Upper body\n\n## Main lift\n### Bench Press\n3 sets of 8.\n\n## Shoulders\nMode: superset\n### Overhead Press\n3 × 6\n### Face Pull\n3 × 12–15';
  vault.files[lower] = '# Lower body\n\n## Legs\n### Barbell Squat\n3 × 5\n### Romanian Deadlift\n3 × 8\n## Core\n### Plank\nHold for 45 seconds.';
  for (const path of [upper, lower]) {
    if (!parseWorkoutPlan(vault.files[path], catalog).plan) throw new Error('Invalid seed plan.');
  }
  const repo = splits(vault, () => localDate(now));
  const split = await repo.create({ title: 'Upper and lower', items: [
    { kind: 'plan', path: upper }, { kind: 'plan', path: lower }, { kind: 'rest' },
  ] });
  await repo.save({ ...splitExpectation(split, split.notes[0].path), action: 'activate' });
  vault.files[automaticPath] = toCsv(await ledger(vault));
  return vault;
}
