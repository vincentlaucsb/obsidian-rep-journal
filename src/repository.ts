import type { TFile } from 'obsidian';
import { automaticCsv, automaticCsvFilename, exportSnapshotFilename, type ExportFormat } from './exports.ts';
import { isWorkoutFilePath, journalFolder, normalizeJournalFolder } from './journal-paths.ts';
import { needsMigration } from './repo/migrate.ts';
import { migrateVault } from './repo/vault-migration.ts';
import {
  changeWorkout, compareWorkouts, createWorkout, errorMessage, type Exercise, type ExerciseDetails, type ExerciseNote,
  type LedgerData, type Workout, type WorkoutChange, type WorkoutFile, type WorkoutSet,
} from './model.ts';
import { ExerciseRepository, parseExerciseNote } from './repo/exercise-repository.ts';
import { LedgerRecordCache } from './repo/record-cache.ts';
import { ensureFolder, readRecords, uniqueRecords, type LedgerVault } from './repo/vault-records.ts';
import { diskFileRevision, type StatDiskFile } from './repo/workout-snapshot.ts';

import { addSession, checkUniqueSessions, csvLayout, editSession, logDay, monthPath, parsePartition, storageFile, updateMonth, type MonthWriter } from './repo/partitions.ts';
import { csvEngine } from './quail.ts';

const workoutCreations = new WeakMap<LedgerVault, Promise<WorkoutFile>>();
function isSource(path: string): boolean {
  return path.endsWith('.json') || storageFile(path);
}

class WorkoutChangedSinceLoad extends Error {}
interface TodayPreview { date: string; show(data: LedgerData): void | Promise<void> }
type CsvSource = 'cached' | { reading: Promise<LedgerData> };
interface DesktopWrites {
  dayWorkout(path: string, update: (text: string | undefined) => string): Promise<string>;
  withAutomaticCsvLock(write: () => Promise<void>): Promise<void>;
}

export class LedgerRepository {
  readonly history?: import('./month-history.ts').MonthHistory;
  private readonly vault: LedgerVault;
  private readonly exercises: ExerciseRepository;
  private readonly statFile?: StatDiskFile;
  private readonly readRecordText: (path: string) => Promise<string>;
  private readonly desktopWrites?: DesktopWrites;
  private readonly records = new LedgerRecordCache();
  private readonly exerciseFiles = new WeakMap<ExerciseNote[], Set<string>>();
  readonly root: string;
  private readonly checkFolder: () => Promise<boolean>;

  private automaticCsvUpdate?: Promise<void>;
  private automaticCsvRequest?: 'fresh' | CsvSource;

  constructor(vault: LedgerVault, root = journalFolder, statFile?: StatDiskFile, readRecordText = (path: string) => vault.adapter.read(path),
    desktopWrites?: DesktopWrites, checkFolder: () => Promise<boolean> = async () => true, history?: import('./month-history.ts').MonthHistory) {
    this.history = history;
    this.checkFolder = checkFolder;
    this.vault = vault;
    this.root = normalizeJournalFolder(root);
    this.exercises = new ExerciseRepository(vault, this.root);
    this.statFile = statFile;
    this.readRecordText = async (path) => {
      if (storageFile(path) && !desktopWrites && vault.adapter.readBinary) {
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await vault.adapter.readBinary(path));
      }
      return readRecordText(path);
    };
    this.desktopWrites = desktopWrites;
  }

  async read({ fresh = false, todayPreview }: { fresh?: boolean; todayPreview?: TodayPreview } = {}): Promise<LedgerData & { unreadableMonths?: string[] }> {
    const issues: string[] = [];
    const unreadableMonths: string[] = [];
    const exercisesRead = this.readExercises(issues, fresh);
    const [exercises, workouts] = await Promise.all([
      exercisesRead,
      this.readWorkouts(issues, fresh, unreadableMonths, todayPreview && {
        date: todayPreview.date,
        show: async (today) => {
          const exercises = await exercisesRead;
          const localIssues = [...issues];
          const workouts = uniqueRecords(today, ({ workout }) => workout.id, localIssues)
            .sort((a, b) => compareWorkouts(a.workout, b.workout));
          await todayPreview.show({ exercises, workouts, issues: localIssues });
        },
      }),
    ]);
    return {
      exercises,
      workouts: uniqueRecords(workouts, ({ workout }) => workout.id, issues).sort((a, b) => compareWorkouts(a.workout, b.workout)),
      issues: issues.sort(),
      ...(unreadableMonths.length ? { unreadableMonths } : {}),
    };
  }

  private async readWorkouts(issues: string[], fresh: boolean, unreadableMonths: string[], preview?: { date: string; show(today: WorkoutFile[]): Promise<void> }): Promise<WorkoutFile[]> {
    try {
      this.history?.observe();
      const paths = await this.monthlyPaths();
      const months = paths.filter(path => path.endsWith('.csv'));
      this.records.partitions.retain(months);
      const csv = await csvEngine();
      const load = async (path: string) => {
        const parse = (text: string) => parsePartition(csv, this.root, path, text);
        const read = () => this.readRecordText(path);
        if (fresh) return parse(await read());
        return this.records.partitions.read(path, await this.recordRevision(path).catch(() => undefined), read, parse);
      };
      const current = preview && monthPath(this.root, preview.date);
      const loadMonth = (path: string) => load(path).catch((error: unknown) => {
        unreadableMonths.push(path.slice(-11, -4));
        throw error;
      });
      const today = current && months.includes(current) ? (await readRecords([current], loadMonth, issues))[0] ?? [] : [];
      if (preview) await preview.show(today.filter(file => file.workout.date === preview.date));
      const rest = await readRecords(months.filter(path => path !== current), loadMonth, issues);
      const groups = today.length ? [today, ...rest] : rest;
      const files = groups.flat();
      if (fresh) checkUniqueSessions(files);
      else this.records.index.validate(groups);
      return files;
    } catch (error) {
      issues.push(errorMessage(error));
      return [];
    }
  }

  async readExercises(issues: string[] = [], fresh = false): Promise<ExerciseNote[]> {
    const paths = this.exercises.paths();
    this.records.exercises.retain(paths);
    const notes = await this.exercises.read(issues, paths, async (path) => {
      const read = () => this.readRecordText(path);
      const parse = (text: string) => parseExerciseNote(path, text);
      if (fresh) return parse(await read());
      return this.records.exercises.read(path, await this.recordRevision(path).catch(() => undefined), read, parse);
    });
    // An Exercises folder can also contain Markdown without exercise frontmatter.
    this.exerciseFiles.set(notes, new Set(paths));
    return notes;
  }

  async readAutomaticSessions(date: string): Promise<WorkoutFile[]> {
    const paths = await this.monthlyPaths();
    const path = monthPath(this.root, date);
    if (!paths.includes(path)) return [];
    return parsePartition(await csvEngine(), this.root, path, await this.readRecordText(path))
      .filter(file => file.workout.date === date);
  }

  async readOpenExercise(exercises: ExerciseNote[], exercise: ExerciseNote): Promise<ExerciseNote | undefined> {
    const exercisePaths = this.exercises.paths();
    const notes = this.exerciseFiles.get(exercises);
    if (!notes || notes.size !== exercisePaths.length || exercisePaths.some((path) => !notes.has(path))) return;
    const text = await this.readRecordText(exercise.path).catch(async (error: unknown) => {
      if (await this.vault.adapter.exists(exercise.path)) throw error;
    });
    if (text === undefined) return;
    const live = parseExerciseNote(exercise.path, text);
    if (live?.id === exercise.id) return live;
  }

  async readWorkoutFiles(paths: readonly string[] | null) {
    const data = await this.read();
    if (data.issues.length > (data.unreadableMonths?.length ?? 0)) throw new Error(data.issues[0]);
    const requested = paths && new Set(paths);
    return { files: requested ? data.workouts.filter(file => requested.has(file.path)) : data.workouts, unreadable: [] as string[], unreadableMonths: data.unreadableMonths };
  }

  async appendOpenWorkout(original: WorkoutFile, set: WorkoutSet, isActive: (current: Workout) => boolean): Promise<WorkoutFile | undefined> {
    try {
      return await this.updateWorkout(original.workout.date, { kind: 'add', set }, original, isActive);
    } catch (error) {
      if (!(error instanceof WorkoutChangedSinceLoad)) throw error;
    }
  }

  saveStarter(starter: Exercise): Promise<ExerciseNote> {
    return this.exercises.saveStarter(starter);
  }

  saveExercise(details: ExerciseDetails, original?: ExerciseNote, id?: string): Promise<ExerciseNote> {
    return this.exercises.saveExercise(details, original, id);
  }

  tidyExerciseNotes(renameFile: (file: TFile, path: string) => Promise<void>): ReturnType<ExerciseRepository['tidyExerciseNotes']> {
    return this.exercises.tidyExerciseNotes(renameFile);
  }

  async saveWorkout(date: string, change: WorkoutChange, original?: WorkoutFile, newWorkoutId?: string): Promise<WorkoutFile> {
    if (!original) {
      const workout = changeWorkout(createWorkout(date), change);
      if (newWorkoutId) workout.id = newWorkoutId;
      const pending = workoutCreations.get(this.vault) ?? Promise.resolve();
      const creation = pending.catch(() => undefined).then(() => this.createWorkoutFile(workout));
      workoutCreations.set(this.vault, creation);
      try {
        return await creation;
      } finally {
        if (workoutCreations.get(this.vault) === creation) {
          workoutCreations.delete(this.vault);
        }
      }
    }

    return this.updateWorkout(date, change, original);
  }

  private async monthlyPaths(): Promise<string[]> {
    let paths = await this.workoutPaths();
    if (needsMigration(this.root, paths)) {
      await migrateVault(this.vault, this.root, () => this.workoutPaths(), this.checkFolder);
      paths = await this.workoutPaths();
    }
    if (!await csvLayout(this.root, paths, this.readRecordText)) throw new Error('Workout storage disappeared. Finish syncing and retry.');
    return paths;
  }

  private readonly writeMonth: MonthWriter = (path, update) =>
    this.history ? this.history.write(path, update, this.plainMonth) : this.plainMonth(path, update);

  private readonly plainMonth: MonthWriter = async (path, update) => {
    if (this.desktopWrites) return this.desktopWrites.dayWorkout(path, update);
    const disk = this.vault.adapter;
    if (!await disk.exists(path)) {
      const text = update();
      try {
        await this.vault.create(path, text);
        return text;
      } catch (error) {
        if (!await disk.exists(path)) throw error;
      }
    }
    // Mobile process() supplies decoded text. Check it against strictly decoded
    // bytes so malformed UTF-8 cannot be silently rewritten as replacement text.
    const verified = disk.readBinary ? await this.readRecordText(path) : undefined;
    return disk.process(path, text => {
      if (verified !== undefined && verified !== text) throw new Error('Workout CSV changed while saving. Refresh and retry.');
      return update(text);
    });
  };

  async saveDaySet(date: string, set: WorkoutSet): Promise<WorkoutFile> {
    await this.monthlyPaths();
    return updateMonth(this.root, date, this.writeMonth, files => logDay(this.root, date, files, set));
  }

  private async updateWorkout(date: string, change: WorkoutChange, original: WorkoutFile, isActive?: (current: Workout) => boolean): Promise<WorkoutFile> {
    if (!isWorkoutFilePath(original.path, this.root)) {
      throw new Error('The workout is outside the workout folder.');
    }
    await this.monthlyPaths();
    return updateMonth(this.root, date, this.writeMonth, files => editSession(files, original, change, current => {
      if (isActive && !isActive(current)) throw new WorkoutChangedSinceLoad();
    }));
  }

  async writeExport(format: ExportFormat, text: string): Promise<string> {
    const folder = await ensureFolder(this.vault, `${this.root}/Exports`);
    while (true) {
      const path = `${folder}/${exportSnapshotFilename(format)}`;
      if (await this.vault.adapter.exists(path)) continue;
      try {
        return (await this.vault.create(path, text)).path;
      } catch (error: unknown) {
        if (!await this.vault.adapter.exists(path)) throw error;
      }
    }
  }

  refreshAutomaticCsv(source?: CsvSource): Promise<void> {
    if (this.automaticCsvRequest !== 'fresh') this.automaticCsvRequest = source ?? 'fresh';
    this.automaticCsvUpdate ??= this.updateAutomaticCsv();
    return this.automaticCsvUpdate;
  }

  private async updateAutomaticCsv(): Promise<void> {
    try {
      while (this.automaticCsvRequest) {
        const request = this.automaticCsvRequest;
        this.automaticCsvRequest = undefined;
        try {
          const save = async () => {
            const data = request === 'fresh' ? await this.read({ fresh: true }) :
              request === 'cached' || this.desktopWrites ? await this.read() : await request.reading;
            await this.writeAutomaticCsv(data);
          };
          if (this.desktopWrites) {
            // The view's scan warms the record cache. Verify its revisions under the shared export lock.
            if (typeof request !== 'string') await request.reading;
            await this.desktopWrites.withAutomaticCsvLock(save);
          } else await save();
        } catch (error: unknown) {
          if (!this.automaticCsvRequest) throw error;
        }
      }
    } finally {
      this.automaticCsvUpdate = undefined;
    }
  }

  private async recordRevision(path: string): Promise<string | undefined> {
    // Obsidian's public ctime is the creation time, which stays fixed on some external writes.
    const stat = await this.statFile?.(path);
    if (stat?.isFile()) return diskFileRevision(stat);
  }

  private async writeAutomaticCsv(data: LedgerData): Promise<void> {
    if (this.automaticCsvRequest) return;
    const text = await automaticCsv(data, () => !!this.automaticCsvRequest);
    if (text === undefined || this.automaticCsvRequest) return;
    const folder = await ensureFolder(this.vault, `${this.root}/Exports`);
    const path = `${folder}/${automaticCsvFilename}`;
    if (!await this.vault.adapter.exists(path)) {
      await this.vault.create(path, text);
      return;
    }
    if (await this.vault.adapter.read(path) === text) return;
    const file = this.vault.getFileByPath(path);
    if (file) await this.vault.modify(file, text);
    else await this.vault.adapter.write(path, text);
  }

  private async workoutPaths(): Promise<string[]> {
    const path = this.root + '/Workouts';
    const disk = this.vault.adapter;
    if (!await disk.exists(path)) return [];
    const { files, folders } = await disk.list(path);
    const years = folders.filter(folder => /^\d{4}$/.test(folder.slice(path.length + 1)));
    const nested = await Promise.all(years.map(async year => (await disk.list(year)).files));
    return [...files, ...nested.flat()].filter(isSource).sort();
  }

  private async createWorkoutFile(workout: Workout): Promise<WorkoutFile> {
    await this.monthlyPaths();
    return updateMonth(this.root, workout.date, this.writeMonth, files => addSession(this.root, files, workout));
  }
}
