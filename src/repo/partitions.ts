import { dayWorkoutPath, nextWorkoutSession, workoutFilename } from '../journal-paths.ts';
import { appendDaySet } from '../journal-workflow.ts';
import { changeWorkout, isRecord, type Workout, type WorkoutChange, type WorkoutFile, type WorkoutSet } from '../model.ts';
import { csvEngine } from '../quail.ts';
import { parseWorkoutCsvSync, serializeWorkoutCsvSync } from '../workout-csv.ts';

export function formatPath(folder: string): string {
  return folder + '/Workouts/format.rj';
}

export function monthPath(folder: string, date: string): string {
  return folder + '/Workouts/' + date.slice(0, 7) + '.csv';
}

export function parseFormat(text: string): string[] {
  const format: unknown = JSON.parse(text);
  if (!isRecord(format) || format.version !== 1 || !Array.isArray(format.months) ||
      !format.months.every((month): month is string => typeof month === 'string' && /^\d{4}-(0[1-9]|1[012])$/.test(month)) ||
      new Set(format.months).size !== format.months.length) {
    throw new Error('Unsupported workout storage format. Check format.rj and the plugin version.');
  }
  return format.months;
}

export function checkPartitions(folder: string, paths: string[], months: string[]): void {
  const present = new Set(paths);
  for (const month of months) {
    const path = monthPath(folder, month);
    if (!present.has(path)) throw new Error('Missing migrated partition ' + path + '. Finish syncing or restore it from backup.');
  }
  for (const path of paths) {
    if (path === formatPath(folder)) continue;
    if (!/^\d{4}-(0[1-9]|1[012])\.csv$/.test(path.slice(folder.length + '/Workouts/'.length))) {
      throw new Error('Conflicting file ' + path + '. Finish migration or reconcile the files before saving.');
    }
  }
}

export function storageFile(path: string): boolean {
  return /\.(?:rj|csv)$/i.test(path);
}

export async function csvLayout(folder: string, paths: string[], read: (path: string) => Promise<string>): Promise<boolean> {
  if (!paths.some(storageFile)) return false;
  const marker = formatPath(folder);
  if (!paths.includes(marker)) throw new Error('Missing ' + marker + '. Finish migration or synchronization before continuing.');
  checkPartitions(folder, paths, parseFormat(await read(marker)));
  return true;
}

type Engine = Awaited<ReturnType<typeof csvEngine>>;

// Keep legacy session keys stable for the editor, plan references and retry logic.
// Never resolve a path from the table against a host filesystem.
export function parsePartition(csv: Engine, folder: string, path: string, text: string): WorkoutFile[] {
  const files = parseWorkoutCsvSync(csv, text);
  for (const file of files) {
    if (monthPath(folder, file.workout.date) !== path) throw new Error('Workout ' + file.workout.id + ' belongs in a different month.');
    file.path = folder + '/Workouts/' + file.path;
  }
  return files;
}

// A parsed month is immutable. Remove all superseded months before adding
// replacements so that moving a session between months works in either order.
export class PartitionIndex {
  private readonly known = new Set<WorkoutFile[]>();
  private readonly paths = new Set<string>();
  private readonly workouts = new Set<string>();
  private readonly sets = new Set<string>();

  validate(groups: WorkoutFile[][]): void {
    const present = new Set(groups);
    for (const group of this.known) {
      if (present.has(group)) continue;
      this.known.delete(group);
      for (const { path, workout } of group) {
        this.paths.delete(path);
        this.workouts.delete(workout.id);
        for (const set of workout.sets) this.sets.delete(set.id);
      }
    }
    try {
      for (const group of groups) {
        if (this.known.has(group)) continue;
        for (const { path, workout } of group) {
          if (this.paths.has(path) || this.workouts.has(workout.id)) throw new Error('Duplicate workout path or ID at ' + path);
          this.paths.add(path);
          this.workouts.add(workout.id);
          for (const { id } of workout.sets) {
            if (this.sets.has(id)) throw new Error('Duplicate set ID ' + id + ' at ' + path);
            this.sets.add(id);
          }
        }
        this.known.add(group);
      }
    } catch (error) {
      // A partial insert must never validate a later read.
      this.known.clear();
      this.paths.clear();
      this.workouts.clear();
      this.sets.clear();
      throw error;
    }
  }
}

export function checkUniqueSessions(files: WorkoutFile[]): void {
  new PartitionIndex().validate([files]);
}

export type MonthWriter = (path: string, update: (before?: string) => string) => Promise<string>;

// Run the entire transform under the host's per-file lock/process callback.
// The desktop adapter may retry the callback against newer bytes.
export async function updateMonth<T>(folder: string, date: string, write: MonthWriter, apply: (files: WorkoutFile[]) => T): Promise<T> {
  const csv = await csvEngine();
  const path = monthPath(folder, date);
  const prefix = folder + '/Workouts/';
  let result!: T;
  await write(path, (before) => {
    const files = before === undefined ? [] : parsePartition(csv, folder, path, before);
    const originals = files.slice();
    result = apply(files);
    if (before !== undefined && files.length === originals.length && files.every((file, i) => file === originals[i])) return before;
    return serializeWorkoutCsvSync(csv, files.map(({ path: key, workout }) => {
      if (monthPath(folder, workout.date) !== path || !key.startsWith(prefix)) throw new Error('Invalid workout partition.');
      return { path: key.slice(prefix.length), workout };
    }));
  });
  return result;
}

export function addSession(folder: string, files: WorkoutFile[], workout: Workout): WorkoutFile {
  const { date } = workout;
  const session = nextWorkoutSession(date, files.map(file => file.path));
  const path = folder + '/Workouts/' + date.slice(0, 4) + '/' + workoutFilename(date, session);
  const file = { path, workout };
  files.push(file);
  return file;
}

export function logDay(folder: string, date: string, files: WorkoutFile[], set: WorkoutSet): WorkoutFile {
  const path = dayWorkoutPath(folder, date);
  const index = files.findIndex(file => file.path === path);
  const current = files[index];
  const workout = appendDaySet(date, set, current?.workout);
  if (workout === current?.workout) return current;
  const saved = { path, workout };
  files[index < 0 ? files.length : index] = saved;
  return saved;
}

export function editSession(files: WorkoutFile[], original: WorkoutFile, change: WorkoutChange, check?: (current: Workout) => void): WorkoutFile {
  const index = files.findIndex(file => file.path === original.path);
  const current = files[index]?.workout;
  if (!current || current.id !== original.workout.id || current.date !== original.workout.date || current.createdAt !== original.workout.createdAt) {
    throw new Error('The workout changed. Refresh and try again.');
  }
  check?.(current);
  const saved = { path: original.path, workout: changeWorkout(current, change) };
  files[index] = saved;
  return saved;
}
