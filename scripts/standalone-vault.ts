import * as fs from 'node:fs/promises';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate, setTimeout as wait } from 'node:timers/promises';
import { parseDocument } from 'yaml';
import { exactRepRecordIds, progressExercises } from '../src/analytics.ts';
import { readCatalogExercise } from '../src/catalog.ts';
import { exportSnapshotFilename, serializeExport, type ExportFormat } from '../src/exports.ts';
import {
  desktopMonthWriter, usesCsvForDay, ensureDirectory, exerciseNoteHeader, existingVaultFile, hasErrorCode, isInside, lockImportVault, readImportExercises, readImportVault, readJournalFolder, readLiveImportExercise,
  replaceVaultFile, unchangedImportVaultRecords, writeAutomaticCsv, writeImportVault, writeNewFile,
} from './import-vault.ts';
import { appendDaySet, isWorkoutPlanPath, maxPlanBytes, prepareDaySet, prepareExerciseEdit, prepareLogSet, prepareStarter, prepareWorkoutEdit, readLogSetInput, workoutSaveResult, type WorkoutSaveResult, type PlanNote } from '../src/journal-workflow.ts';
import { editSession, logDay, updateMonth } from '../src/repo/partitions.ts';
import { dayWorkoutPath } from '../src/journal-paths.ts';
import {
  changeWorkout, createWorkout, errorMessage, exerciseFrontmatter, exerciseUnitFields, localDate, parseWorkout, type Exercise, type ExerciseNote, type LedgerData,
  type WeightUnit, type WorkoutChange, type WorkoutFile,
} from '../src/model.ts';
import { isPlanYear, type DatedPlanNote, type DatedPlanRepository, type PlanPickerRepository } from '../src/repo/plan-repository.ts';
import type { LedgerRecordCache } from '../src/repo/record-cache.ts';
import { readChangedWorkoutFiles } from '../src/repo/vault-records.ts';
import { diskFileRevision, ledgerWithCommittedWorkout, type RecordRevisions } from '../src/repo/workout-snapshot.ts';
import { automaticCsvLockTarget, updateDesktopJournalFile, withDesktopAutomaticCsvLock } from '../src/desktop-journal-settings.ts';
import { createSplitRepository } from '../src/repo/split-repository.ts';
import { splitFolder } from '../src/training-split.ts';
import type { MeasurementSystem } from '../src/units.ts';
import { parseWorkoutPlan } from '../src/workout-plan.ts';

export interface StandaloneVault {
  root: string;
  folder?: string;
  records?: LedgerRecordCache;
  read(revisions?: RecordRevisions): ReturnType<typeof readImportVault>;
}

const exercisePaths = new WeakMap<StandaloneVault, Map<string, string>>();

export function rememberStandaloneExercises(store: StandaloneVault, exercises: readonly ExerciseNote[]): void {
  exercisePaths.set(store, new Map(exercises.map(({ id, path }) => [id, path])));
}

export function readStandaloneWorkoutFiles(root: string, folder: string, paths: readonly string[]) {
  return readChangedWorkoutFiles(folder, paths, async (path) => {
    try {
      return await readFile(await existingVaultFile(root, path), 'utf8');
    } catch (error: unknown) {
      if (!hasErrorCode(error, 'ENOENT')) throw error;
    }
  });
}

export async function readStandalonePlan(store: StandaloneVault, folder: string, path: string) {
  if (!/\.md$/i.test(path)) throw new Error('Choose a Markdown workout plan.');
  const file = await existingVaultFile(store.root, path);
  if ((await lstat(file)).size > maxPlanBytes) throw new Error('The plan is too large to open.');
  const [markdown, exercises] = await Promise.all([readFile(file, 'utf8'), readImportExercises(store.root, folder)]);
  const result = parseWorkoutPlan(markdown, exercises);
  if (result.plan) return result;
  return parseWorkoutPlan(markdown, progressExercises((await store.read()).data));
}

async function listDatedPlanPaths(root: string, folder: string): Promise<string[]> {
  const plans = `${folder}/Plans`;
  const plansDirectory = join(root, plans);
  if (!isInside(root, plansDirectory)) return [];
  for (let directory = plansDirectory; directory !== root; directory = dirname(directory)) {
    if (!(await lstat(directory).catch(() => undefined))?.isDirectory()) return [];
  }
  const paths: string[] = [];
  for (const year of await readdir(plansDirectory, { withFileTypes: true }).catch(() => [])) {
    if (!year.isDirectory() || !isPlanYear(year.name)) continue;
    const path = `${plans}/${year.name}`;
    const entries = await readdir(join(root, path), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) if (entry.isFile()) paths.push(`${path}/${entry.name}`);
  }
  return paths;
}

export async function listStandaloneDatedPlans(root: string, folder: string, data: LedgerData, repository: DatedPlanRepository): Promise<DatedPlanNote[]> {
  const paths = await listDatedPlanPaths(root, folder);
  return repository.read(paths, progressExercises(data), async (path) => {
    const file = await existingVaultFile(root, path);
    if ((await lstat(file)).size <= maxPlanBytes) return readFile(file, 'utf8');
  });
}

async function listPlanPaths(root: string, journalFolder: string): Promise<string[]> {
  const paths: string[] = [];
  const folders = [''];
  while (folders.length) {
    const folder = folders.pop() ?? '';
    const entries = await readdir(join(root, folder), { withFileTypes: true }).catch((error: unknown) => {
      if (!folder) throw error;
      return [];
    });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (isWorkoutPlanPath(`${path}/`, journalFolder)) folders.push(path);
      } else if (entry.isFile() && /\.md$/i.test(entry.name) && isWorkoutPlanPath(path, journalFolder)) {
        paths.push(path);
      }
    }
  }
  return paths;
}

export async function listStandalonePlans(root: string, journalFolder: string, repository: PlanPickerRepository): Promise<PlanNote[]> {
  const [exercises, paths] = await Promise.all([readImportExercises(root, journalFolder), listPlanPaths(root, journalFolder)]);
  return repository.read(paths, exercises, async (path) => {
    const file = join(root, path);
    const stat = await lstat(file, { bigint: true });
    if (!stat.isFile() || stat.size > maxPlanBytes) return;
    return { revision: diskFileRevision(stat), read: () => readFile(file, 'utf8') };
  });
}

export function standaloneSplits(root: string, folder: string) {
  const directory = splitFolder(folder);
  async function splitDirectoryExists(): Promise<boolean> {
    for (let path = join(root, directory); path !== root; path = dirname(path)) {
      const stat = await lstat(path).catch((error: unknown) => {
        if (!hasErrorCode(error, 'ENOENT')) throw error;
      });
      if (!stat) return false;
      if (!stat.isDirectory()) throw new Error(`Expected a directory at ${directory}.`);
    }
    return true;
  }
  async function read(path: string) {
    const absolute = await existingVaultFile(root, path);
    if ((await lstat(absolute)).size > maxPlanBytes) throw new Error('The split file is too large to open.');
    return readFile(absolute, 'utf8');
  }
  return createSplitRepository(folder, {
    async listNotes() {
      if (!await splitDirectoryExists()) return [];
      return (await readdir(join(root, directory), { withFileTypes: true }))
        .filter((entry) => entry.isFile()).map(({ name }) => `${directory}/${name}`);
    },
    listPlanPaths: () => listPlanPaths(root, folder),
    readNote: read,
    async readState(path) {
      if (!await splitDirectoryExists()) return;
      return read(path).catch((error: unknown) => {
        if (!hasErrorCode(error, 'ENOENT')) throw error;
        return undefined;
      });
    },
    async updateState(path, update) {
      await ensureDirectory(root, folder, 'Splits');
      await updateDesktopJournalFile(fs, join(root, path), { label: path }, randomUUID(), wait, update);
    },
    async createNote(path, markdown) {
      await ensureDirectory(root, folder, 'Splits');
      try {
        await writeNewFile(join(root, path), markdown);
      } catch (error) {
        if (hasErrorCode(error, 'EEXIST')) throw new Error('A split with that filename already exists. Choose another name.');
        throw error;
      }
    },
  });
}

async function applyToWorkout(root: string, folder: string, saved: WorkoutFile, change: WorkoutChange): Promise<WorkoutFile> {
  const file = await existingVaultFile(root, saved.path);
  const update = (text?: string): string => {
    if (text === undefined) throw new Error('The workout was removed. Refresh and try again.');
    const workout = parseWorkout(text);
    if (workout.id !== saved.workout.id || workout.date !== saved.workout.date || workout.createdAt !== saved.workout.createdAt) {
      throw new Error('The session changed. Refresh and try again.');
    }
    return `${JSON.stringify(changeWorkout(workout, change), null, 2)}\n`;
  };
  if (saved.path === dayWorkoutPath(folder, saved.workout.date)) {
    const text = await updateDesktopJournalFile(fs, file, { label: saved.path, waitForLock: true }, randomUUID(), wait, update);
    return { path: saved.path, workout: parseWorkout(text) };
  }
  const original = await readFile(file);
  const updated = update(original.toString('utf8'));
  await replaceVaultFile(file, original, updated);
  return { path: saved.path, workout: parseWorkout(updated) };
}

async function withVault<T>(
  store: StandaloneVault, apply: (vault: Awaited<ReturnType<typeof readImportVault>>) => Promise<T>, revisions?: RecordRevisions,
): Promise<T> {
  const lock = await lockImportVault(store.root);
  if ('issue' in lock) throw new Error(lock.issue.message);
  try {
    return await apply(await store.read(revisions));
  } finally {
    await lock.release();
  }
}

type HistoryRead = ReturnType<StandaloneVault['read']>;
const readingHistory = new WeakMap<StandaloneVault, { version: number; reading?: HistoryRead }>();
function historyState(store: StandaloneVault) {
  let state = readingHistory.get(store);
  if (!state) {
    state = { version: 0 };
    readingHistory.set(store, state);
  }
  return state;
}

function readStandaloneHistory(store: StandaloneVault, exportLocked = false): HistoryRead {
  const state = historyState(store);
  if (exportLocked || !state.reading) {
    const reading = (async () => {
      await setImmediate();
      for (;;) {
        const version = state.version;
        try {
          const vault = await store.read();
          if (version === state.version) return vault;
        } catch (error: unknown) {
          if (version === state.version) throw error;
        }
      }
    })().finally(() => { if (state.reading === reading) state.reading = undefined; });
    state.reading = reading;
  }
  return state.reading;
}

export async function readStandaloneRecords(store: StandaloneVault): Promise<Record<string, string[]>> {
  const { data } = await readStandaloneHistory(store);
  if (data.issues.length) throw new Error(data.issues[0]);
  return exactRepRecordIds(data.workouts.map(({ workout }) => workout));
}

const updatingCsv = new WeakMap<StandaloneVault, { request?: () => HistoryRead; updating?: Promise<void> }>();
function queueStandaloneCsv(store: StandaloneVault, request: () => HistoryRead): Promise<void> {
  let state = updatingCsv.get(store);
  if (!state) {
    state = {};
    updatingCsv.set(store, state);
  }
  const queue = state;
  queue.request = request;
  queue.updating ??= (async () => {
    try {
      while (queue.request) {
        const next = queue.request;
        queue.request = undefined;
        try {
          await withDesktopAutomaticCsvLock(fs, join(store.root, automaticCsvLockTarget), wait, async () => {
            const vault = await next();
            if (!queue.request) await writeAutomaticCsv(vault);
          });
        } catch (error: unknown) {
          if (!queue.request) throw error;
        }
      }
    } finally {
      queue.updating = undefined;
    }
  })();
  return queue.updating;
}

export function refreshStandaloneCsv(store: StandaloneVault): Promise<void> {
  return queueStandaloneCsv(store, () => readStandaloneHistory(store, true));
}

export function saveStandaloneExport(store: StandaloneVault, format: ExportFormat): Promise<string> {
  return withVault(store, async ({ root, data, folder }) => {
    const text = serializeExport(data, format);
    await ensureDirectory(root, folder, 'Exports');
    while (true) {
      const path = `${folder}/Exports/${exportSnapshotFilename(format)}`;
      try {
        await writeNewFile(join(root, path), text);
        return path;
      } catch (error: unknown) {
        if (!hasErrorCode(error, 'EEXIST')) throw error;
      }
    }
  });
}

type ReportAutomaticCsvError = (message?: string) => void;

async function reuseWorkoutSnapshot(
  vault: Awaited<ReturnType<typeof readImportVault>>, revisions: RecordRevisions, saved: WorkoutFile,
): Promise<LedgerData | undefined> {
  if (vault.csv) return;
  const data = ledgerWithCommittedWorkout(vault.data, saved);
  if (!data) return;
  try {
    if (!await unchangedImportVaultRecords(vault.root, vault.folder, revisions, saved.path)) return;
    const file = await existingVaultFile(vault.root, saved.path);
    if (await readFile(file, 'utf8') === `${JSON.stringify(saved.workout, null, 2)}\n`) return data;
  } catch {
    // Use a fresh read to report vault issues when the committed snapshot cannot be verified.
  }
}

async function withVaultEdit<T extends WorkoutFile | ExerciseNote>(
  store: StandaloneVault, reportAutomaticCsv: ReportAutomaticCsvError,
  apply: (vault: Awaited<ReturnType<typeof readImportVault>>) => Promise<T>, trackWorkout = false,
): Promise<T> {
  const revisions: RecordRevisions | undefined = trackWorkout ? new Map() : undefined;
  const { vault, saved } = await withVault(store, async (vault) => ({ vault, saved: await apply(vault) }), revisions);
  if (!('workout' in saved)) exercisePaths.get(store)?.set(saved.id, saved.path);
  historyState(store).version++;
  try {
    await queueStandaloneCsv(store, async () => {
      const data = revisions && 'workout' in saved ? await reuseWorkoutSnapshot(vault, revisions, saved) : undefined;
      return data ? { ...vault, data } : store.read();
    });
    reportAutomaticCsv();
  } catch (error: unknown) {
    reportAutomaticCsv(errorMessage(error));
  }
  return saved;
}

async function writeWorkoutChange(
  vault: Awaited<ReturnType<typeof readImportVault>>, date: string, change: WorkoutChange, original?: WorkoutFile, newWorkoutId?: string,
): Promise<WorkoutFile> {
  if (vault.csv && original) {
    if (vault.issues.length) throw new Error(vault.issues[0].message);
    return updateMonth(vault.folder, date, desktopMonthWriter(vault.root), files => editSession(files, original, change));
  }
  if (original) return applyToWorkout(vault.root, vault.folder, original, change);
  const workout = changeWorkout(createWorkout(date), change);
  if (newWorkoutId) workout.id = newWorkoutId;
  const result = await writeImportVault(vault, { exercises: [], workouts: [workout], skippedWorkoutIds: [], issues: [] });
  const path = result.written.workouts[0]?.path;
  if (!path) throw new Error(result.issues[0]?.message ?? 'Could not create a workout.');
  return { path, workout };
}

async function saveStandaloneDaySet(store: StandaloneVault, request: ReturnType<typeof readLogSetInput>, unit: WeightUnit,
  reportAutomaticCsv: ReportAutomaticCsvError, system: MeasurementSystem | undefined, now: Date): Promise<WorkoutSaveResult> {
  const { root } = store;
  const folder = store.folder ?? await readJournalFolder(root);
  const known = exercisePaths.get(store)?.get(request.exerciseId);
  const note = known ? await readLiveImportExercise(root, known) : undefined;
  const exerciseIssues: Parameters<typeof readImportExercises>[2] = [];
  const exercises = note?.id === request.exerciseId ? [note] : await readImportExercises(root, folder, exerciseIssues, undefined, store.records);
  if (note?.id !== request.exerciseId && !exerciseIssues.length) rememberStandaloneExercises(store, exercises);
  const issues = exerciseIssues.map(({ path, message }) => `${path}: ${message}`);
  const set = prepareDaySet({ exercises, issues }, request, unit, system, now);
  const saved = await saveDay();
  historyState(store).version++;
  void refreshStandaloneCsv(store).then(() => reportAutomaticCsv(), (error: unknown) => reportAutomaticCsv(errorMessage(error)));
  return saved;

  async function saveDay() {
    if (await usesCsvForDay(root, folder, request.date)) {
      return updateMonth(folder, request.date, desktopMonthWriter(root), files => logDay(folder, request.date, files, set));
    }
    const path = dayWorkoutPath(folder, request.date);
    await ensureDirectory(root, folder, `Workouts/${request.date.slice(0, 4)}`);
    const text = await updateDesktopJournalFile(fs, join(root, path), { label: path, waitForLock: true }, randomUUID(), wait, (text) => {
      const current = text === undefined ? undefined : parseWorkout(text);
      const workout = appendDaySet(request.date, set, current);
      return workout === current && text !== undefined ? text : `${JSON.stringify(workout, null, 2)}\n`;
    });
    const workout = parseWorkout(text);
    return { path, workout };
  }
}

export function saveStandaloneSet(
  store: StandaloneVault, input: unknown, unit: WeightUnit, reportAutomaticCsv: ReportAutomaticCsvError, system?: MeasurementSystem,
): Promise<WorkoutSaveResult> {
  const now = new Date();
  const request = readLogSetInput(input, localDate(now));
  if (request.dayLog) return saveStandaloneDaySet(store, request, unit, reportAutomaticCsv, system, now);
  return withVaultEdit(store, reportAutomaticCsv, async (vault) => {
    const prepared = prepareLogSet(vault.data, request, unit, system, now);
    if ('replay' in prepared) return workoutSaveResult(vault.data, prepared.replay);
    const saved = await writeWorkoutChange(vault, request.date, { kind: 'add', set: prepared.set }, prepared.original);
    return workoutSaveResult(vault.data, saved, prepared.set.id);
  }, true);
}

export function editStandaloneWorkout(store: StandaloneVault, input: unknown, today: string, reportAutomaticCsv: ReportAutomaticCsvError, system?: MeasurementSystem): Promise<WorkoutSaveResult> {
  return withVaultEdit(store, reportAutomaticCsv, async (vault) => {
    const prepared = prepareWorkoutEdit(vault.data, input, today, system);
    if ('replay' in prepared) return workoutSaveResult(vault.data, prepared.replay);
    const saved = await writeWorkoutChange(vault, prepared.date, prepared.change, prepared.original, prepared.newWorkoutId);
    return workoutSaveResult(vault.data, saved);
  }, true);
}

async function writeNewExercise(vault: Awaited<ReturnType<typeof readImportVault>>, exercise: Exercise): Promise<ExerciseNote> {
  const result = await writeImportVault(vault, { exercises: [exercise], workouts: [], skippedWorkoutIds: [], issues: [] });
  const path = result.written.exercises[0]?.path;
  if (!path) throw new Error(result.issues[0]?.message ?? 'Could not create an exercise.');
  return { ...exercise, path };
}

export function addStandaloneStarter(store: StandaloneVault, id: unknown, reportAutomaticCsv: ReportAutomaticCsvError): Promise<ExerciseNote> {
  return withVaultEdit(store, reportAutomaticCsv, (vault) => {
    const prepared = prepareStarter(vault.data, id);
    return prepared.existing ? Promise.resolve(prepared.existing) : writeNewExercise(vault, prepared.starter);
  });
}

export function editStandaloneExercise(store: StandaloneVault, input: unknown, unit: WeightUnit, reportAutomaticCsv: ReportAutomaticCsvError): Promise<ExerciseNote> {
  return withVaultEdit(store, reportAutomaticCsv, async (vault) => {
    const prepared = prepareExerciseEdit(vault.data, input, unit);
    if ('replay' in prepared) return prepared.replay;
    const { original, exercise } = prepared;
    if (!original) return writeNewExercise(vault, exercise);
    const { path, ...before } = original;
    const file = await existingVaultFile(vault.root, path);
    const originalBytes = await readFile(file);
    const text = originalBytes.toString('utf8');
    const head = exerciseNoteHeader(text);
    if (!head) throw new Error('The exercise changed. Refresh and try again.');
    const yaml = parseDocument(head[1]);
    if (yaml.errors.length || JSON.stringify(readCatalogExercise(yaml.toJS() as unknown)) !== JSON.stringify(before)) {
      throw new Error('The exercise changed. Refresh and try again.');
    }
    const properties = exerciseFrontmatter(exercise);
    for (const [key, value] of Object.entries(properties)) yaml.set(key, value);
    for (const key of exerciseUnitFields) if (!(key in properties)) yaml.delete(key);
    const openingEnd = head[0].indexOf('\n') + 1;
    const closingStart = head[0].lastIndexOf('\n') + 1;
    const frontmatter = head[0].includes('\r\n') ? yaml.toString().replace(/\n/g, '\r\n') : yaml.toString();
    await replaceVaultFile(file, originalBytes, text.slice(0, openingEnd) + frontmatter + text.slice(closingStart));
    return { ...exercise, path };
  });
}
