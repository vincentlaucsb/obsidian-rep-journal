import { convertWeight } from './units.ts';
import {
  compareWorkouts, setMeasurements, type ExerciseChoice, type LedgerData, type WeightUnit,
  type Workout, type WorkoutSet,
} from './model.ts';

export interface ExerciseSession {
  workout: Workout;
  sets: WorkoutSet[];
}

interface StrengthEstimate {
  value: number;
  formulas?: { epley: number; brzycki: number };
}

export interface StrengthPoint extends StrengthEstimate {
  date: string;
  sessionId: string;
  set: WorkoutSet;
}

export interface WeeklyVolume {
  date: string;
  sets: number;
  reps: number;
  weight: number;
}

const weekMs = 7 * 24 * 60 * 60 * 1000;

export function weeklyVolume(history: ReadonlyArray<{ date: string; sets: readonly WorkoutSet[] }>, unit: WeightUnit): WeeklyVolume[] {
  const weeks = new Map<number, WeeklyVolume>();
  let earliest = Infinity;
  let lastWeek = -Infinity;
  for (const { date: workoutDate, sets } of history) {
    const date = new Date(workoutDate);
    const monday = date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    earliest = Math.min(earliest, monday);
    lastWeek = Math.max(lastWeek, monday);
    if (monday < lastWeek - 11 * weekMs) continue;
    const week = weeks.get(monday) ?? { date: date.toISOString().slice(0, 10), sets: 0, reps: 0, weight: 0 };
    week.sets += sets.length;
    for (const { reps = 0, load } of sets) {
      week.reps += reps;
      if (load?.mode === 'weight' || load?.mode === 'added') {
        week.weight += convertWeight(load.value, load.unit, unit) * reps;
      }
    }
    weeks.set(monday, week);
  }
  const firstWeek = Math.max(earliest, lastWeek - 11 * weekMs);
  const result: WeeklyVolume[] = [];
  for (let monday = firstWeek; monday <= lastWeek; monday += weekMs) {
    result.push(weeks.get(monday) ?? { date: new Date(monday).toISOString().slice(0, 10), sets: 0, reps: 0, weight: 0 });
  }
  return result;
}

export function exactRepRecords(workouts: readonly Workout[], exerciseId?: string): Map<string, Set<WorkoutSet>> {
  return chronologicalRecords([...workouts].sort(compareWorkouts), exerciseId);
}

export function chronologicalRecords(workouts: Iterable<Pick<Workout, 'id' | 'sets'>>, exerciseId?: string): Map<string, Set<WorkoutSet>> {
  const best = new Map<string, { value: number; unit: WeightUnit }>();
  const records = new Map<string, Set<WorkoutSet>>();
  for (const workout of workouts) {
    for (const set of workout.sets) {
      const { load, reps } = set;
      if (set.warmup || (exerciseId !== undefined && set.exerciseId !== exerciseId) || !reps ||
        (load?.mode !== 'weight' && load?.mode !== 'added') || load.value <= 0) continue;
      const key = set.exerciseId + '/' + load.mode + '/' + reps;
      const previous = best.get(key);
      if (previous) {
        const weight = convertWeight(load.value, load.unit, previous.unit);
        // Unit conversion can move an exact tie by one floating-point step.
        const tolerance = load.unit === previous.unit ? 0 : Math.max(weight, previous.value) * Number.EPSILON;
        if (weight - previous.value <= tolerance) continue;
      }
      best.set(key, load);
      if (previous === undefined) continue;
      const earned = records.get(workout.id) ?? new Set<WorkoutSet>();
      earned.add(set);
      records.set(workout.id, earned);
    }
  }
  return records;
}

export function exactRepRecordIds(workouts: readonly Workout[]): Record<string, string[]> {
  return Object.fromEntries([...exactRepRecords(workouts)].map(([workoutId, sets]) => [
    workoutId, [...sets].map(({ id }) => id),
  ]));
}

export function exerciseHistory(workouts: Workout[], exerciseId: string): ExerciseSession[] {
  return workouts
    .map((workout) => ({ workout, sets: workout.sets.filter((set) => set.exerciseId === exerciseId) }))
    .filter((entry) => entry.sets.length > 0)
    .sort((a, b) => compareWorkouts(b.workout, a.workout));
}

export function progressExercises(data: LedgerData): ExerciseChoice[] {
  const workouts = data.workouts.map(({ workout }) => workout).sort((a, b) => compareWorkouts(b, a));
  function* latestFirst() {
    for (const workout of workouts) yield* workout.sets;
  }
  return exerciseCatalog(data.exercises, latestFirst());
}

export function exerciseCatalog(exercises: ExerciseChoice[], latest: Iterable<WorkoutSet>): ExerciseChoice[] {
  const catalog = new Map<string, ExerciseChoice>(exercises.map((exercise) => [exercise.id, exercise]));
  for (const set of latest) {
    if (catalog.has(set.exerciseId)) continue;
    catalog.set(set.exerciseId, {
      id: set.exerciseId, name: set.exerciseName, aliases: [], equipment: '', archived: false, missingNote: true,
      loadMode: set.load?.mode ?? 'bodyweight',
      unit: set.load && set.load.mode !== 'bodyweight' ? set.load.unit : 'lb',
      measurements: setMeasurements(set), tags: [],
    });
  }
  return [...catalog.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function strengthEstimate(set: WorkoutSet, unit: WeightUnit): StrengthEstimate | null {
  const { load, reps } = set;
  if (load?.mode !== 'weight' || load.value <= 0 || reps === undefined || reps < 1 || reps > 10 || !Number.isInteger(reps)) return null;
  const weight = convertWeight(load.value, load.unit, unit);
  if (reps === 1) return { value: weight };
  const epley = weight * (1 + reps / 30);
  const brzycki = weight * 36 / (37 - reps);
  return { value: (epley + brzycki) / 2, formulas: { epley, brzycki } };
}

export function estimatedMax(set: WorkoutSet, unit: WeightUnit): number | null {
  return strengthEstimate(set, unit)?.value ?? null;
}

export function strengthTrend(history: ExerciseSession[], unit: WeightUnit): StrengthPoint[] {
  const points: StrengthPoint[] = [];
  for (const { workout, sets } of [...history].sort((a, b) => compareWorkouts(a.workout, b.workout))) {
    let best: StrengthPoint | undefined;
    for (const set of sets) {
      const estimate = strengthEstimate(set, unit);
      if (estimate && (!best || estimate.value > best.value)) {
        best = { date: workout.date, sessionId: workout.id, set, ...estimate };
      }
    }
    if (best) points.push(best);
  }
  return points;
}
