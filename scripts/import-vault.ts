import * as fs from 'node:fs/promises';
import type { Buffer } from 'node:buffer';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, open, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { readCatalogExercise } from '../src/catalog.ts';
import { appendExerciseGuides } from '../src/exercise-guides.ts';
import { automaticCsvFilename, toCsv } from '../src/exports.ts';
import { datedWorkoutPaths, exerciseFilename, journalFolder, journalSettingsFile, nextWorkoutSession, normalizeJournalFolder, parseJournalFolder, workoutFilename } from '../src/journal-paths.ts';
import { addSession, checkUniqueSessions, csvLayout, formatPath, monthPath, parsePartition, storageFile, updateMonth, type MonthWriter } from '../src/repo/partitions.ts';
import { csvEngine } from '../src/quail.ts';
import { updateDesktopJournalFile, writeDesktopJournalSettings } from '../src/desktop-journal-settings.ts';
import {
  compareWorkouts, errorMessage, exerciseFrontmatter, isRecord, parseWorkout, readExercise,
  type Exercise, type ExerciseNote, type LedgerData, type Workout, type WorkoutFile,
} from '../src/model.ts';
import { diskFileRevision, unchangedRecords, type RecordRevisions } from '../src/repo/workout-snapshot.ts';
import type { LedgerRecordCache, ParsedRecords } from '../src/repo/record-cache.ts';
import { type ImportIssue, type WorkoutImportPlan } from '../src/workout-import.ts';

export interface ImportVault {
  root: string;
  folder: string;
  data: LedgerData;
  issues: ImportIssue[];
  csv?: boolean;
}

interface WrittenRecords {
  exercises: Array<{ exerciseId: string; path: string }>;
  workouts: Array<{ workoutId: string; path: string }>;
}

export function hasErrorCode(error: unknown, ...codes: string[]): boolean {
  return isRecord(error) && typeof error.code === 'string' && codes.includes(error.code);
}

export function isInside(root: string, path: string): boolean {
  const remainder = relative(root, path);
  return remainder !== '' && remainder !== '..' && !remainder.startsWith('..' + sep) && !isAbsolute(remainder);
}

export async function existingVaultFile(root: string, path: string): Promise<string> {
  if (!path || path.includes('\\') || path.startsWith('/') || path.split('/').some((part) => !part || part === '.' || part === '..' || part.startsWith('.'))) {
    throw new Error('Choose a file inside the vault.');
  }
  const canonicalRoot = await realpath(root);
  const candidate = resolve(canonicalRoot, path);
  if (!isInside(canonicalRoot, candidate) || !(await lstat(candidate)).isFile()) throw new Error('Choose a file inside the vault.');
  const actual = await realpath(candidate);
  if (!isInside(canonicalRoot, actual)) throw new Error('Choose a file inside the vault.');
  return actual;
}

export class VaultFileChanged extends Error {
  constructor() {
    super('The file changed. Refresh and try again.');
  }
}

export async function replaceVaultFile(file: string, original: Buffer, updated: string): Promise<void> {
  const temporary = join(dirname(file), `.rep-journal-edit-${randomUUID()}.tmp`);
  const retryDelays = [20, 40, 80, 160, 320, 640, 800];
  await writeFile(temporary, updated, { flag: 'wx' });
  try {
    for (let attempt = 0; ; attempt++) {
      const stat = await lstat(file).catch((error: unknown) => {
        if (!hasErrorCode(error, 'ENOENT')) throw error;
      });
      if (!stat?.isFile() || !(await readFile(file)).equals(original)) throw new VaultFileChanged();
      try {
        await rename(temporary, file);
        return;
      } catch (error: unknown) {
        const delay = retryDelays[attempt];
        // Windows can briefly deny a rename while another process holds the file open.
        if (delay === undefined || !hasErrorCode(error, 'EBUSY', 'EPERM', 'EACCES')) throw error;
        await wait(delay);
      }
    }
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    if (!(await lstat(path)).isDirectory()) throw new Error('Expected a directory.');
    return true;
  } catch (error: unknown) {
    if (hasErrorCode(error, 'ENOENT')) return false;
    throw error;
  }
}

export async function readJournalSettingsBytes(root: string): Promise<Buffer | undefined> {
  const settings = join(root, journalSettingsFile);
  try {
    if (!(await lstat(settings)).isFile()) throw new Error(`Expected a file at ${journalSettingsFile}.`);
    return await readFile(settings);
  } catch (error: unknown) {
    if (hasErrorCode(error, 'ENOENT')) return;
    throw error;
  }
}

export async function readJournalFolder(root: string): Promise<string> {
  const bytes = await readJournalSettingsBytes(root);
  return bytes ? parseJournalFolder(bytes.toString('utf8')) : journalFolder;
}

export function updateJournalSettings(root: string, changes: Record<string, unknown>): Promise<void> {
  return writeDesktopJournalSettings(fs, join(root, journalSettingsFile), changes, randomUUID(), wait);
}

function directoryPrefixes(path: string): string[] {
  const parts = path.split('/');
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

export function exerciseNoteHeader(text: string): RegExpExecArray | null {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(text);
  if (header?.index === 0) return header;
  if (/^\uFEFF?---[ \t]*\r?\n/.test(text) && /^set_ledger_id:/m.test(text)) {
    throw new Error('Exercise frontmatter needs a closing --- line.');
  }
  return null;
}

function readNote(text: string): Exercise | null {
  const header = exerciseNoteHeader(text);
  return header ? readCatalogExercise(parse(header[1])) : null;
}

function readExerciseNote(path: string, text: string): ExerciseNote | null {
  const exercise = readNote(text);
  return exercise ? { ...exercise, path } : null;
}

export async function readLiveImportExercise(root: string, path: string): Promise<ExerciseNote | null> {
  try {
    return readExerciseNote(path, await readFile(await existingVaultFile(root, path), 'utf8'));
  } catch (error: unknown) {
    if (!hasErrorCode(error, 'ENOENT')) throw error;
    return null;
  }
}

async function listRecords(root: string, section: string, kind: 'exercises' | 'workouts', date?: string, flat = false): Promise<string[]> {
  for (const directory of directoryPrefixes(section)) {
    if (!await directoryExists(join(root, directory))) return [];
  }
  const paths: string[] = [];
  const pending = [section];
  const extension = kind === 'exercises' ? '.md' : '.json';
  while (pending.length) {
    const folder = pending.pop();
    if (!folder) break;
    const entries = await readdir(join(root, folder), { withFileTypes: true });
    for (const entry of entries) {
      const path = `${folder}/${entry.name}`;
      if (!flat && entry.isDirectory() && (kind === 'exercises' || (folder === section && (date ? entry.name === date.slice(0, 4) : /^\d{4}$/.test(entry.name))))) pending.push(path);
      else if (entry.isFile() && (entry.name.endsWith(extension) || (kind === 'workouts' && storageFile(entry.name)))) paths.push(path);
      else if (entry.isSymbolicLink() && kind === 'workouts') throw new Error('Cannot verify linked workout path ' + path);
    }
  }
  return date && !paths.some(storageFile) ? datedWorkoutPaths(date, paths) : paths.sort();
}

export function listWorkoutFiles(root: string, folder: string): Promise<string[]> {
  return listRecords(root, `${folder}/Workouts`, 'workouts');
}

async function readRecords<T extends { path: string }>(
  paths: string[],
  read: (path: string) => Promise<T | null>,
  kind: string,
  idFor: (entry: T) => string,
  issues: ImportIssue[],
): Promise<T[]> {
  const records: T[] = [];
  const seen = new Map<string, string>();
  for (let start = 0; start < paths.length; start += 24) {
    const batch = paths.slice(start, start + 24);
    const results = await Promise.allSettled(batch.map(read));
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') {
        issues.push({
          code: 'VAULT_RECORD_UNREADABLE', path: batch[index],
          message: `Could not read the ${kind}. ${errorMessage(result.reason)} Repair the file and retry.`,
        });
        continue;
      }
      if (!result.value) continue;
      const id = idFor(result.value);
      const duplicate = seen.get(id);
      if (duplicate) {
        issues.push({
          code: 'VAULT_DUPLICATE_ID', path: result.value.path,
          message: `The ${kind} ID ${id} also appears at ${duplicate}. Resolve the duplicate and retry.`,
        });
      } else {
        seen.set(id, result.value.path);
        records.push(result.value);
      }
    }
  }
  return records;
}

export async function resolveImportVaultRoot(vaultPath: string): Promise<string> {
  const root = await realpath(vaultPath);
  if (!await directoryExists(root)) throw new Error('Expected an existing Obsidian vault directory.');
  return root;
}

const lockName = '.rep-journal-import.lock';

export async function lockImportVault(root: string): Promise<
  { release: () => Promise<void> } | { issue: ImportIssue }
> {
  const path = join(root, lockName);
  let lock: Awaited<ReturnType<typeof open>>;
  try {
    lock = await open(path, 'wx');
  } catch (error: unknown) {
    if (!hasErrorCode(error, 'EEXIST')) throw error;
    return {
      issue: {
        code: 'VAULT_IMPORT_LOCKED', path: lockName,
        message: `Another import may be running. Wait for it and retry. If no importer is running for this vault, remove the abandoned ${lockName} file and retry.`,
      },
    };
  }
  try {
    try {
      await lock.writeFile(JSON.stringify({ host: hostname(), pid: process.pid, startedAt: new Date().toISOString() }), 'utf8');
    } finally {
      await lock.close();
    }
  } catch (error: unknown) {
    await unlink(path).catch(() => undefined);
    throw error;
  }
  return { release: () => unlink(path) };
}

export async function readImportVault(root: string, configuredFolder?: string, revisions?: RecordRevisions, cache?: LedgerRecordCache, date?: string): Promise<ImportVault> {
  const folder = configuredFolder === undefined ? await readJournalFolder(root) : normalizeJournalFolder(configuredFolder);
  const issues: ImportIssue[] = [];
  const workoutPaths: string[] = [];
  const workoutsFolder = `${folder}/Workouts`;
  try {
    workoutPaths.push(...await (date ? listRecords(root, workoutsFolder, 'workouts', date) : listWorkoutFiles(root, folder)));
  } catch (error: unknown) {
    issues.push({ code: 'VAULT_DIRECTORY_UNREADABLE', path: workoutsFolder, message: errorMessage(error) });
  }

  const csv = workoutPaths.some(storageFile);
  if (!date) {
    cache?.workouts.retain(workoutPaths);
    cache?.partitions.retain(workoutPaths);
    if (!csv) cache?.index.validate([]);
  }
  async function readMonths(): Promise<WorkoutFile[]> {
    try {
      await csvLayout(folder, workoutPaths, path => readFile(join(root, path), 'utf8'));
      const engine = await csvEngine();
      const paths = workoutPaths.filter(path => path !== formatPath(folder) && (!date || path === monthPath(folder, date)));
      const groups = await readRecords(paths, async path => ({
        path, files: await readRecord(root, path, text => parsePartition(engine, folder, path, text), revisions, cache?.partitions),
      }), 'workout partition', entry => entry.path, issues);
      const files = groups.flatMap(group => group.files);
      if (cache && !date) cache.index.validate(groups.map(group => group.files));
      else checkUniqueSessions(files);
      return date ? files.filter(file => file.workout.date === date) : files;
    } catch (error) {
      issues.push({ code: 'VAULT_RECORD_UNREADABLE', path: workoutsFolder, message: errorMessage(error) });
      return [];
    }
  }
  const [exercises, workouts] = await Promise.all([
    readImportExercises(root, folder, issues, revisions, cache),
    csv ? readMonths() : readRecords<WorkoutFile>(workoutPaths, async (path) => {
      const workout = await readRecord(root, path, parseWorkout, revisions, cache?.workouts);
      return date && workout.date !== date ? null : { path, workout };
    }, 'workout', ({ workout }) => workout.id, issues),
  ]);
  issues.sort((a, b) => a.path.localeCompare(b.path));
  return {
    root, folder, csv,
    data: {
      exercises,
      workouts: workouts.sort((a, b) => compareWorkouts(a.workout, b.workout)),
      issues: issues.map((issue) => `${issue.path}: ${issue.message}`),
    },
    issues,
  };
}

export async function readImportExercises(root: string, folder: string, issues: ImportIssue[] = [], revisions?: RecordRevisions, cache?: LedgerRecordCache): Promise<ExerciseNote[]> {
  const directory = `${folder}/Exercises`;
  let paths: string[];
  try {
    paths = await listRecords(root, directory, 'exercises');
  } catch (error: unknown) {
    issues.push({ code: 'VAULT_DIRECTORY_UNREADABLE', path: directory, message: errorMessage(error) });
    return [];
  }
  cache?.exercises.retain(paths);
  const exercises = await readRecords(paths, (path) => readRecord(root, path, (text) =>
    readExerciseNote(path, text), revisions, cache?.exercises), 'exercise note', (exercise) => exercise.id, issues);
  return exercises.sort((a, b) => a.name.localeCompare(b.name));
}

async function recordRevision(root: string, path: string): Promise<string | undefined> {
  const stat = await lstat(join(root, path), { bigint: true });
  if (stat.isFile()) return diskFileRevision(stat);
}

async function readRecord<T>(root: string, path: string, parse: (text: string) => T, revisions?: RecordRevisions, cache?: ParsedRecords<T>): Promise<T> {
  const revision = cache || revisions ? await recordRevision(root, path).catch(() => undefined) : undefined;
  revisions?.set(path, revision);
  const read = async () => storageFile(path) ? new TextDecoder('utf-8', { fatal: true }).decode(await readFile(join(root, path)))
    : readFile(join(root, path), 'utf8');
  return cache ? cache.read(path, revision, read, parse) : parse(await read());
}

export async function unchangedImportVaultRecords(root: string, folder: string, revisions: RecordRevisions, committedPath: string): Promise<boolean> {
  const [exercises, workouts] = await Promise.all([
    listRecords(root, `${folder}/Exercises`, 'exercises'),
    listWorkoutFiles(root, folder),
  ]);
  return unchangedRecords([...exercises, ...workouts], revisions, committedPath, (path) => recordRevision(root, path));
}

export async function writeNewFile(path: string, text: string): Promise<void> {
  const temporary = join(dirname(path), `.rep-journal-import-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx');
  try {
    try {
      await file.writeFile(text, 'utf8');
    } finally {
      await file.close();
    }
    try {
      // Publish a complete file while keeping the existing destination on a race.
      await link(temporary, path);
    } catch (error: unknown) {
      if (!hasErrorCode(error, 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV')) throw error;
      await copyFile(temporary, path, constants.COPYFILE_EXCL);
    }
  } finally {
    // A temporary file is never treated as a vault record.
    await unlink(temporary).catch(() => undefined);
  }
}

async function saveNewExercise(root: string, path: string, exercise: Exercise): Promise<'written' | 'same' | 'occupied'> {
  const properties = exerciseFrontmatter(exercise);
  const absolute = join(root, path);
  try {
    const markdown = appendExerciseGuides(`---\n${stringify(properties, { lineWidth: 0 })}---\n`, exercise);
    await writeNewFile(absolute, markdown);
    return 'written';
  } catch (error: unknown) {
    if (!hasErrorCode(error, 'EEXIST')) throw error;
    if (!(await lstat(absolute)).isFile()) throw new Error('Expected an exercise note file.');
    const existing = readNote(await readFile(absolute, 'utf8'));
    if (existing?.id !== exercise.id) return 'occupied';
    if (isDeepStrictEqual(existing, readExercise(properties))) return 'same';
    throw new Error('This exercise ID was saved with different content. Replan the import and resolve the conflict.');
  }
}

async function saveNewWorkout(root: string, path: string, workout: Workout): Promise<'written' | 'same' | 'occupied'> {
  const absolute = join(root, path);
  try {
    await writeNewFile(absolute, `${JSON.stringify(workout, null, 2)}\n`);
    return 'written';
  } catch (error: unknown) {
    if (!hasErrorCode(error, 'EEXIST')) throw error;
    if (!(await lstat(absolute)).isFile()) throw new Error('Expected a workout file.');
    const existing = parseWorkout(await readFile(absolute, 'utf8'));
    if (existing.id !== workout.id) return 'occupied';
    if (isDeepStrictEqual(existing, workout)) return 'same';
    throw new Error('This workout ID was saved with different content. Replan the import and resolve the conflict.');
  }
}

export async function ensureDirectory(root: string, folder: string, section: string): Promise<void> {
  for (const path of directoryPrefixes(`${folder}/${section}`)) {
    const absolute = join(root, path);
    if (await directoryExists(absolute)) continue;
    try {
      await mkdir(absolute);
    } catch (error: unknown) {
      if (!hasErrorCode(error, 'EEXIST') || !await directoryExists(absolute)) throw error;
    }
  }
}

export async function writeAutomaticCsv({ root, folder, data }: ImportVault): Promise<void> {
  const text = toCsv(data);
  await ensureDirectory(root, folder, 'Exports');
  const path = `${folder}/Exports/${automaticCsvFilename}`;
  const file = await existingVaultFile(root, path).catch((error: unknown) => {
    if (hasErrorCode(error, 'ENOENT')) return undefined;
    throw error;
  });
  if (!file) {
    await writeNewFile(join(root, path), text);
    return;
  }
  const previous = await readFile(file);
  if (text !== previous.toString('utf8')) await replaceVaultFile(file, previous, text);
}

export function desktopMonthWriter(root: string): MonthWriter {
  return (path, update) => updateDesktopJournalFile(fs, join(root, path), { label: path, waitForLock: true }, randomUUID(), wait, update);
}

export async function usesCsvForDay(root: string, folder: string, date: string): Promise<boolean> {
  const paths = await listRecords(root, folder + '/Workouts', 'workouts', date, true);
  if (!paths.some(storageFile)) return false;
  return csvLayout(folder, await listWorkoutFiles(root, folder), path => readFile(join(root, path), 'utf8'));
}

export async function writeImportVault(vault: ImportVault, plan: WorkoutImportPlan): Promise<{
  written: WrittenRecords; skippedWorkoutIds: string[]; issues: ImportIssue[];
}> {
  const { folder, root } = vault;
  const written: WrittenRecords = { exercises: [], workouts: [] };
  const skippedWorkoutIds: string[] = [];
  const issues: ImportIssue[] = [];
  let path: string = folder;
  try {
    if (plan.exercises.length) {
      path = `${folder}/Exercises`;
      await ensureDirectory(root, folder, 'Exercises');
    }
    for (const exercise of plan.exercises) {
      for (let number = 1; ; number++) {
        path = `${folder}/Exercises/${exerciseFilename(exercise, number)}`;
        const result = await saveNewExercise(root, path, exercise);
        if (result === 'written') written.exercises.push({ exerciseId: exercise.id, path });
        if (result !== 'occupied') break;
      }
    }

    if (vault.csv) {
      if (vault.issues.length) throw new Error(vault.issues[0].message);
      const groups = new Map<string, Workout[]>();
      for (const workout of plan.workouts) {
        const month = workout.date.slice(0, 7);
        const group = groups.get(month) ?? [];
        group.push(workout);
        groups.set(month, group);
      }
      for (const [month, group] of groups) {
        path = monthPath(folder, month);
        const saved = await updateMonth(folder, month, desktopMonthWriter(root), files =>
          group.map(workout => addSession(folder, files, workout)));
        for (const file of saved) written.workouts.push({ workoutId: file.workout.id, path: file.path });
      }
      return { written, skippedWorkoutIds, issues };
    }

    const pathsForDate = new Map<string, Set<string>>();
    for (const { path: existingPath } of vault.data.workouts) {
      const date = existingPath.slice(existingPath.lastIndexOf('/') + 1).slice(0, 10);
      const existingPaths = pathsForDate.get(date) ?? new Set<string>();
      existingPaths.add(existingPath);
      pathsForDate.set(date, existingPaths);
    }
    for (const workout of plan.workouts) {
      const section = `Workouts/${workout.date.slice(0, 4)}`;
      path = `${folder}/${section}`;
      await ensureDirectory(root, folder, section);
      const paths = pathsForDate.get(workout.date) ?? new Set<string>();
      pathsForDate.set(workout.date, paths);
      let session = nextWorkoutSession(workout.date, [...paths]);
      while (true) {
        path = `${folder}/${section}/${workoutFilename(workout.date, session)}`;
        const result = await saveNewWorkout(root, path, workout);
        paths.add(path);
        if (result === 'written') written.workouts.push({ workoutId: workout.id, path });
        if (result === 'same') skippedWorkoutIds.push(workout.id);
        if (result !== 'occupied') break;
        session++;
      }
    }
  } catch (error: unknown) {
    issues.push({
      code: 'VAULT_WRITE_FAILED', path,
      message: `${errorMessage(error)} The written list shows completed files. After resolving the problem, retry the same input.`,
    });
  }
  return { written, skippedWorkoutIds, issues };
}
