import { exerciseCatalog, type ExerciseSession } from './analytics.ts';
import { pickerTags } from './catalog.ts';
import { formatProgress, summarizeHistory, type exerciseProgress } from './journal-workflow.ts';
import { compareWorkouts, type ExerciseChoice, type LedgerData, type WeightUnit, type Workout } from './model.ts';
import type { MeasurementSystem } from './units.ts';

type Report = ReturnType<typeof exerciseProgress>;

// One instance per loaded journal. Workouts and notes are immutable snapshots.
// An edit can change all later PRs for that exercise and session numbers for
// other exercises on the same day. Invalidate both, retaining unrelated reports.
export class ProgressIndex {
  private readonly workouts = new Map<string, Workout>();
  private readonly days = new Map<string, Workout[]>();
  private readonly histories = new Map<string, ExerciseSession[]>();
  private readonly reports = new Map<string, ReturnType<typeof formatProgress>>();
  private readonly choices = new Map<string, ExerciseChoice>();
  private exercises: ExerciseChoice[] = [];
  private tags: Report['tags'] = [];
  private notes: LedgerData['exercises'];
  private unit?: WeightUnit;
  private system?: MeasurementSystem;

  constructor(data: LedgerData) {
    this.notes = data.exercises;
    const ordered = data.workouts.map(file => file.workout).sort((a, b) => compareWorkouts(b, a));
    for (const workout of ordered) this.add(workout);
    for (const day of this.days.values()) day.reverse();
    this.catalog();
  }

  private add(workout: Workout) {
    this.workouts.set(workout.id, workout);
    const day = this.days.get(workout.date);
    if (day) day.push(workout);
    else this.days.set(workout.date, [workout]);
    // Most exercises occur in short consecutive runs. Slice once to give
    // each session an exact-sized array. Supersets can revisit a run later.
    const { sets } = workout;
    for (let start = 0; start < sets.length;) {
      const id = sets[start].exerciseId;
      let end = start + 1;
      while (end < sets.length && sets[end].exerciseId === id) end++;
      const history = this.histories.get(id);
      const latest = history?.at(-1);
      if (latest?.workout === workout) {
        for (let i = start; i < end; i++) latest.sets.push(sets[i]);
      } else {
        const session = { workout, sets: sets.slice(start, end) };
        if (history) history.push(session);
        else this.histories.set(id, [session]);
      }
      start = end;
    }
  }

  private catalog() {
    const latest = Array.from(this.histories.values(), history => history[0]);
    latest.sort((a, b) => compareWorkouts(b.workout, a.workout));
    this.exercises = exerciseCatalog(this.notes, latest.map(session => session.sets[0]));
    this.tags = pickerTags(this.exercises);
    this.choices.clear();
    for (const exercise of this.exercises) this.choices.set(exercise.id, exercise);
  }

  replaceExercises(notes: LedgerData['exercises']) {
    this.notes = notes;
    this.reports.clear();
    this.catalog();
  }

  update(workout: Workout, previousId = workout.id) {
    // A sync can replace a day file between opening the form and saving.
    const old = this.workouts.get(previousId);
    const touched = new Set(workout.sets.map(set => set.exerciseId));
    if (old) {
      this.workouts.delete(previousId);
      for (const set of old.sets) touched.add(set.exerciseId);
      const day = this.days.get(old.date)!;
      day.splice(day.indexOf(old), 1);
      if (!day.length) this.days.delete(old.date);
      for (const id of touched) {
        const history = this.histories.get(id);
        if (!history) continue;
        const position = history.findIndex(session => session.workout === old);
        if (position >= 0) history.splice(position, 1);
        if (!history.length) this.histories.delete(id);
      }
    }
    this.add(workout);
    this.days.get(workout.date)!.sort(compareWorkouts);
    for (const id of touched) {
      this.histories.get(id)?.sort((a, b) => compareWorkouts(b.workout, a.workout));
      this.reports.delete(id);
    }
    for (const date of new Set([old?.date ?? workout.date, workout.date])) {
      for (const session of this.days.get(date) ?? []) {
        for (const set of session.sets) this.reports.delete(set.exerciseId);
      }
    }
    this.catalog();
  }

  report(exerciseId: string | null, unit: WeightUnit, system?: MeasurementSystem): Report {
    if (this.unit !== unit || this.system !== system) {
      this.unit = unit;
      this.system = system;
      this.reports.clear();
    }
    const selected = exerciseId === null ? undefined : this.choices.get(exerciseId);
    const key = selected?.id ?? '';
    let detail = this.reports.get(key);
    if (!detail) {
      const history = summarizeHistory(this.histories.get(key) ?? [], selected?.weightUnit ?? unit, (date, id) => {
        const day = this.days.get(date)!;
        return day.length > 1 ? day.indexOf(this.workouts.get(id)!) + 1 : undefined;
      });
      detail = formatProgress(history, selected, system);
      this.reports.set(key, detail);
    }
    return { exercises: this.exercises, selected, tags: this.tags, ...detail };
  }
}
