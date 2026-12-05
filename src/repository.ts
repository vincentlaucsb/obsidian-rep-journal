import type { TFile } from 'obsidian';
import { automaticCsvFilename, exportSnapshotFilename, toCsv, type ExportFormat } from './exports.ts';
import { datedWorkoutPaths, dayWorkoutPath, isWorkoutFilePath, journalFolder, nextWorkoutSession, normalizeJournalFolder, workoutFilename } from './journal-paths.ts';
import { appendDaySet } from './journal-workflow.ts';
import {
  changeWorkout, compareWorkouts, createWorkout, parseWorkout, type Exercise, type ExerciseDetails, type ExerciseNote,
  type LedgerData, type Workout, type WorkoutChange, type WorkoutFile, type WorkoutSet,
} from './model.ts';
import { ExerciseRepository, parseExerciseNote } from './repo/exercise-repository.ts';
import { LedgerRecordCache } from './repo/record-cache.ts';
import { ensureFolder, readChangedWorkoutFiles, readRecords, uniqueRecords, type LedgerVault } from './repo/vault-records.ts';
import { diskFileRevision, ledgerWithCommittedWorkout, unchangedRecords, type StatDiskFile, type RecordRevisions, type WorkoutSnapshot } from './repo/workout-snapshot.ts';

const workoutCreations = new WeakMap<LedgerVault, Promise<WorkoutFile>>();
class WorkoutChangedSinceLoad extends Error {}
interface TodayPreview { date: string; show(data: LedgerData): void | Promise<void> }
type CsvSource = { snapshot: WorkoutSnapshot; saved: WorkoutFile } | { reading: Promise<LedgerData> };
interface DesktopWrites {
  dayWorkout(path: string, update: (text: string | undefined) => string): Promise<string>;
  withAutomaticCsvLock(write: () => Promise<void>): Promise<void>;
}

export class LedgerRepository {
  private readonly vault: LedgerVault;
  private readonly exercises: ExerciseRepository;
  private readonly statFile?: StatDiskFile;
  private readonly readRecordText: (path: string) => Promise<string>;
  private readonly desktopWrites?: DesktopWrites;
  private readonly records = new LedgerRecordCache();
  private readonly exerciseFiles = new WeakMap<ExerciseNote[], Set<string>>();
  readonly root: string;
  private automaticCsvUpdate?: Promise<void>;
  private automaticCsvRequest?: 'fresh' | CsvSource;

  constructor(vault: LedgerVault, root = journalFolder, statFile?: StatDiskFile, readRecordText = (path: string) => vault.adapter.read(path),
    desktopWrites?: DesktopWrites) {
    this.vault = vault;
    this.root = normalizeJournalFolder(root);
    this.exercises = new ExerciseRepository(vault, this.root);
    this.statFile = statFile;
    this.readRecordText = readRecordText;
    this.desktopWrites = desktopWrites;
  }

  read(options: { fresh?: boolean; todayPreview?: TodayPreview } = {}): Promise<LedgerData> {
    return this.readData(options);
  }

  async readWorkoutSnapshot(): Promise<WorkoutSnapshot> {
    const revisions: RecordRevisions = new Map();
    const data = await this.readData({ revisions });
    return { data, revisions };
  }

  private async readData({ fresh = false, revisions, todayPreview }: {
    fresh?: boolean; revisions?: RecordRevisions; todayPreview?: TodayPreview;
  }): Promise<LedgerData> {
    const issues: string[] = [];
    const exercisesRead = this.readExercises(issues, fresh, revisions);
    const [exercises, workouts] = await Promise.all([
      exercisesRead,
      this.readWorkouts(issues, fresh, revisions, todayPreview && {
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
    };
  }

  private async readWorkouts(issues: string[], fresh: boolean, revisions?: RecordRevisions, preview?: { date: string; show(today: WorkoutFile[]): Promise<void> }): Promise<WorkoutFile[]> {
    const readWorkout = async (path: string) => {
      const read = () => this.readRecordText(path);
      const workout = fresh ? parseWorkout(await read()) :
        await this.records.workouts.read(path, await this.revisionForRead(path, revisions), read, parseWorkout);
      return { path, workout };
    };
    const attempted = new Set<string>();
    let today: WorkoutFile[] = [];
    const paths = await this.workoutPaths(preview && {
      date: preview.date,
      read: async (candidates) => {
        for (const path of candidates) attempted.add(path);
        today = await readRecords(candidates, readWorkout, issues);
        await preview.show(today.filter(({ workout }) => workout.date === preview.date));
      },
    });
    this.records.workouts.retain(paths);
    if (!attempted.size) return readRecords(paths, readWorkout, issues);
    const history = await readRecords(paths.filter((path) => !attempted.has(path)), readWorkout, issues);
    return [...today, ...history].sort((a, b) => a.path.localeCompare(b.path));
  }

  async readExercises(issues: string[] = [], fresh = false, revisions?: RecordRevisions): Promise<ExerciseNote[]> {
    const paths = this.exercises.paths();
    this.records.exercises.retain(paths);
    const notes = await this.exercises.read(issues, paths, async (path) => {
      const read = () => this.readRecordText(path);
      const parse = (text: string) => parseExerciseNote(path, text);
      if (fresh) return parse(await read());
      return this.records.exercises.read(path, await this.revisionForRead(path, revisions), read, parse);
    });
    // An Exercises folder can also contain Markdown without exercise frontmatter.
    this.exerciseFiles.set(notes, new Set(paths));
    return notes;
  }

  async readAutomaticSessions(data: LedgerData, date: string): Promise<WorkoutFile[]> {
    const known = data.workouts.filter(({ workout }) => workout.date === date);
    const { files, folders } = await this.workoutDirectory();
    const listed = await this.listWorkoutYear(date, files, folders);
    const paths = datedWorkoutPaths(date, listed);
    // Include sessions with a user-chosen filename that were identified by the full scan.
    for (const file of known) {
      if (!paths.includes(file.path) && (listed.includes(file.path) || await this.vault.adapter.exists(file.path))) paths.push(file.path);
    }
    if (paths.length === 1 && known.length === 1 && known[0].path === paths[0]) return known;
    const sessions = await Promise.all(paths.map(async (path) => ({ path, workout: parseWorkout(await this.readRecordText(path)) })));
    const issues: string[] = [];
    const unique = uniqueRecords(sessions, ({ workout }) => workout.id, issues);
    if (issues.length) throw new Error(issues[0]);
    return unique.filter(({ workout }) => workout.date === date);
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
    return readChangedWorkoutFiles(this.root, paths ?? await this.workoutPaths(), (path) => this.readRecordText(path).catch(async (error: unknown) => {
      if (await this.vault.adapter.exists(path)) throw error;
      return undefined;
    }));
  }

  async appendOpenWorkout(original: WorkoutFile, set: WorkoutSet, isActive: (current: Workout) => boolean): Promise<WorkoutFile | undefined> {
    try {
      return await this.updateWorkout(original.workout.date, { kind: 'add', set }, original, isActive);
    } catch (error) {
      if (!(error instanceof WorkoutChangedSinceLoad)) throw error;
    }
  }

  private async revisionForRead(path: string, revisions?: RecordRevisions): Promise<string | undefined> {
    const revision = await this.recordRevision(path).catch(() => undefined);
    revisions?.set(path, revision);
    return revision;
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

  async saveDaySet(date: string, set: WorkoutSet): Promise<WorkoutFile> {
    const path = dayWorkoutPath(this.root, date);
    const update = (text?: string): string => {
      const current = text === undefined ? undefined : parseWorkout(text);
      const workout = appendDaySet(date, set, current);
      return workout === current && text !== undefined ? text : this.workoutText(workout);
    };
    if (this.desktopWrites) {
      await ensureFolder(this.vault, path.slice(0, path.lastIndexOf('/')));
      return this.processDayWorkout(path, update);
    }
    const disk = this.vault.adapter;
    if (!await disk.exists(path)) {
      await ensureFolder(this.vault, path.slice(0, path.lastIndexOf('/')));
      const text = update();
      try {
        await this.vault.create(path, text);
        return { path, workout: parseWorkout(text) };
      } catch (error: unknown) {
        if (!await disk.exists(path)) throw error;
      }
    }
    return this.processDayWorkout(path, update);
  }

  private async processDayWorkout(path: string, update: (text?: string) => string): Promise<WorkoutFile> {
    if (this.desktopWrites) {
      return { path, workout: parseWorkout(await this.desktopWrites.dayWorkout(path, update)) };
    }
    const file = this.vault.getFileByPath(path);
    const text = file ? await this.vault.process(file, update) : await this.vault.adapter.process(path, update);
    return { path, workout: parseWorkout(text) };
  }

  private async updateWorkout(date: string, change: WorkoutChange, original: WorkoutFile, isActive?: (current: Workout) => boolean): Promise<WorkoutFile> {
    if (!isWorkoutFilePath(original.path, this.root)) {
      throw new Error('The workout is outside the workout folder.');
    }
    const update = (text?: string): string => {
      if (text === undefined) throw new Error('The workout was removed. Refresh and try again.');
      const current = parseWorkout(text);
      if (isActive && (current.id !== original.workout.id || current.date !== date || !isActive(current))) throw new WorkoutChangedSinceLoad();
      if (current.id !== original.workout.id || current.date !== date || current.createdAt !== original.workout.createdAt) {
        throw new Error('The workout changed. Refresh and try again.');
      }
      return this.workoutText(changeWorkout(current, change));
    };
    if (original.path === dayWorkoutPath(this.root, date)) return this.processDayWorkout(original.path, update);
    const file = this.vault.getFileByPath(original.path);
    const text = file ? await this.vault.process(file, update) : await this.vault.adapter.process(original.path, update);
    return { workout: parseWorkout(text), path: original.path };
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
            let data: LedgerData;
            if (request === 'fresh') data = await this.read({ fresh: true });
            else if ('reading' in request) data = this.desktopWrites ? await this.read() : await request.reading;
            else data = await this.reuseWorkoutSnapshot(request.snapshot, request.saved) ?? await this.read();
            await this.writeAutomaticCsv(data);
          };
          if (this.desktopWrites) {
            // The view's scan warms the record cache. Verify its revisions under the shared export lock.
            if (request !== 'fresh' && 'reading' in request) await request.reading;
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

  private async reuseWorkoutSnapshot(snapshot: WorkoutSnapshot, saved: WorkoutFile): Promise<LedgerData | undefined> {
    const data = ledgerWithCommittedWorkout(snapshot.data, saved);
    if (!data) return;
    for (const [path, revision] of snapshot.revisions) {
      if (path !== saved.path && revision === undefined) return;
    }
    try {
      const workouts = await this.workoutPaths();
      const paths = [...this.exercises.paths(), ...workouts];
      if (!await unchangedRecords(paths, snapshot.revisions, saved.path, (path) => this.recordRevision(path))) return;
      if (await this.vault.adapter.read(saved.path) === this.workoutText(saved.workout)) return data;
    } catch {
      // Use a fresh read to report vault issues when the committed snapshot cannot be verified.
    }
  }

  private async recordRevision(path: string): Promise<string | undefined> {
    // Obsidian's public ctime is the creation time, which stays fixed on some external writes.
    const stat = await this.statFile?.(path);
    if (stat?.isFile()) return diskFileRevision(stat);
  }

  private async writeAutomaticCsv(data: LedgerData): Promise<void> {
    const text = toCsv(data);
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

  private async workoutDirectory() {
    const path = `${this.root}/Workouts`;
    const disk = this.vault.adapter;
    const { files, folders } = await disk.exists(path) ? await disk.list(path) : { files: [], folders: [] };
    return { files, folders: folders.filter((folder) => /^\d{4}$/.test(folder.slice(path.length + 1))) };
  }

  private async listWorkoutYear(date: string, files: string[], folders: string[]): Promise<string[]> {
    const year = `${this.root}/Workouts/${date.slice(0, 4)}`;
    return folders.includes(year) ? [...files, ...(await this.vault.adapter.list(year)).files] : files;
  }

  private async workoutPaths(preview?: { date: string; read(paths: string[]): Promise<void> }): Promise<string[]> {
    const { files, folders } = await this.workoutDirectory();
    const listed = preview ? await this.listWorkoutYear(preview.date, files, folders) : files;
    const currentYear = preview && `${this.root}/Workouts/${preview.date.slice(0, 4)}`;
    if (preview) await preview.read(datedWorkoutPaths(preview.date, listed));
    const rest = folders.filter((folder) => folder !== currentYear);
    const nestedFiles = await Promise.all(rest.map(async (folder) => (await this.vault.adapter.list(folder)).files));
    return [...listed, ...nestedFiles.flat()].filter((file) => file.endsWith('.json')).sort();
  }

  private async createWorkoutFile(workout: WorkoutFile['workout']): Promise<WorkoutFile> {
    const { date } = workout;
    const year = date.slice(0, 4);
    const folder = await ensureFolder(this.vault, `${this.root}/Workouts/${year}`);
    let session = nextWorkoutSession(date, await this.workoutPaths());
    const text = this.workoutText(workout);
    while (true) {
      const path = `${folder}/${workoutFilename(date, session)}`;
      try {
        await this.vault.create(path, text);
        return { workout, path };
      } catch (error: unknown) {
        if (!await this.vault.adapter.exists(path)) throw error;
        session++;
      }
    }
  }

  private workoutText(workout: WorkoutFile['workout']): string {
    return `${JSON.stringify(workout, null, 2)}\n`;
  }
}
