import { compareWorkouts, type Workout, type WorkoutFile, type WorkoutSet } from '../src/model.ts';

export interface DaySet {
  workout: Workout;
  set: WorkoutSet;
}

function datePosition(dates: readonly string[], date: string): number {
  let start = 0;
  let end = dates.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (dates[middle] < date) start = middle + 1;
    else end = middle;
  }
  return start;
}

// Keep the owning file with each row so editing a day never moves a legacy set.
export function setsOnDay(workouts: readonly Workout[], exerciseId?: string): DaySet[] {
  const rows = [];
  for (const workout of workouts) {
    let time = workout.sets.find((set) => set.loggedAt)?.loggedAt ?? workout.createdAt;
    for (const set of workout.sets) {
      time = set.loggedAt ?? time;
      if (!exerciseId || set.exerciseId === exerciseId) rows.push({ workout, set, time });
    }
  }
  return rows.sort((a, b) => a.time.localeCompare(b.time));
}

export class WorkoutDays {
  readonly files: WorkoutFile[];
  private readonly fileIndex = new Map<string, number>();
  private readonly byDate = new Map<string, Workout[]>();
  private readonly datesByExercise = new Map<string, string[]>();
  private readonly dates: string[];

  constructor(files: readonly WorkoutFile[]) {
    this.files = files.slice();
    for (const [index, { workout, path }] of files.entries()) {
      this.fileIndex.set(path, index);
      const day = this.byDate.get(workout.date);
      if (day) day.push(workout);
      else this.byDate.set(workout.date, [workout]);
    }
    this.dates = [...this.byDate.keys()].sort();
    for (const date of this.dates) {
      const day = this.byDate.get(date)!;
      day.sort(compareWorkouts);
      for (const id of this.exerciseIds(day)) {
        const dates = this.datesByExercise.get(id) ?? [];
        dates.push(date);
        this.datesByExercise.set(id, dates);
      }
    }
  }

  on(date: string): readonly Workout[] {
    return this.byDate.get(date) ?? [];
  }

  previous(date: string, exerciseId?: string): string | undefined {
    const dates = exerciseId ? this.datesByExercise.get(exerciseId) : this.dates;
    return dates?.[datePosition(dates, date) - 1];
  }

  next(date: string) {
    const index = datePosition(this.dates, date);
    return this.dates[index + Number(this.dates[index] === date)];
  }

  update(file: WorkoutFile) {
    const { workout, path } = file;
    const position = this.fileIndex.get(path);
    const original = position === undefined ? undefined : this.files[position].workout;
    if (position === undefined) {
      this.fileIndex.set(path, this.files.length);
      this.files.push(file);
    } else this.files[position] = file;
    const day = this.byDate.get(workout.date);
    const before = this.exerciseIds(day ?? []);
    if (!day) {
      this.byDate.set(workout.date, [workout]);
      this.dates.splice(datePosition(this.dates, workout.date), 0, workout.date);
    } else {
      const index = original ? day.indexOf(original) : -1;
      if (index < 0) day.push(workout);
      else day[index] = workout;
      day.sort(compareWorkouts);
    }
    const after = this.exerciseIds(this.on(workout.date));
    for (const id of before) {
      const dates = this.datesByExercise.get(id);
      if (dates && !after.has(id)) dates.splice(datePosition(dates, workout.date), 1);
    }
    for (const id of after) {
      if (before.has(id)) continue;
      const dates = this.datesByExercise.get(id) ?? [];
      dates.splice(datePosition(dates, workout.date), 0, workout.date);
      this.datesByExercise.set(id, dates);
    }
    return original;
  }

  private exerciseIds(day: readonly Workout[]) {
    return new Set(day.flatMap((workout) => workout.sets.map(({ exerciseId }) => exerciseId)));
  }
}
