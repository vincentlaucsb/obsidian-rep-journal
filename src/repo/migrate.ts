import { errorMessage, makeId, type WorkoutFile } from '../model.ts';
import { csvEngine } from '../quail.ts';
import { checkPartitions, checkUniqueSessions, formatPath, monthPath, parseFormat, parsePartition, storageFile } from './partitions.ts';
import { parseLegacyWorkout, serializeWorkoutCsvSync } from '../workout-csv.ts';

export interface MigrationStore {
  list(): Promise<string[]>;
  read: (path: string) => Promise<string>;
  create(path: string, text: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  move(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  checkFolder(): Promise<boolean>;
}

export function needsMigration(folder: string, paths: string[]): boolean {
  return !paths.includes(formatPath(folder)) || paths.some(path => !storageFile(path));
}

// Compare every parsed key, including signed zero, independently of property order.
function identical(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(b, key) && identical(Reflect.get(a, key), Reflect.get(b, key)));
}

export type Stage = 'discover' | 'read' | 'generate' | 'write' | 'verify' | 'beforeCommit' | 'committed' | 'backup' | 'archived';
export type Observer = (stage: Stage, path: string) => void | Promise<void>;
const encoder = new TextEncoder();

export async function migrateWorkouts(store: MigrationStore, folder: string, apply: boolean, observe?: Observer) {
  const { read } = store;
  const prefix = folder + '/Workouts/';
  const marker = formatPath(folder);
  const backup = 'Workouts-legacy-v1';
  await observe?.('discover', prefix);
  const paths = await store.list();
  const committed = paths.includes(marker);
  const archive = folder + '/' + backup;
  if (!committed && await store.exists(archive)) {
    throw new Error('Conflicting backup at ' + archive + ' without format.rj. Finish syncing or restore the missing workout files.');
  }
  const physical = paths.filter(storageFile);
  const legacy = paths.filter(path => !storageFile(path));
  const months = committed ? parseFormat(await read(marker)) : [];
  checkPartitions(folder, physical, months);
  const sources = new Map<string, string>();
  const files: WorkoutFile[] = [];
  const groups = new Map<string, WorkoutFile[]>();
  for (const path of legacy) {
    try {
      await observe?.('read', path);
      const original = await read(path);
      const workout = parseLegacyWorkout(original);
      sources.set(path, original);
      const file = { path, workout };
      files.push(file);
      const partition = monthPath(folder, workout.date);
      const group = groups.get(partition) ?? [];
      group.push(file);
      groups.set(partition, group);
    } catch (error) {
      throw new Error(path + ': ' + errorMessage(error));
    }
  }
  checkUniqueSessions(files);
  const csv = await csvEngine();
  const expected = new Map<string, string>();
  const partitions = new Set(physical.filter(path => path !== marker));
  if (!committed) {
    for (const path of partitions) {
      if (!groups.has(path)) throw new Error('Unexpected uncommitted partition ' + path + '. Reconcile with the original JSON first.');
    }
    for (const [path, group] of groups) {
      await observe?.('generate', path);
      const text = serializeWorkoutCsvSync(csv, group.map(({ path, workout }) => ({ path: path.slice(prefix.length), workout })));
      expected.set(path, text);
      months.push(group[0].workout.date.slice(0, 7));
    }
    months.sort();
    for (const [path, text] of expected) {
      if (partitions.has(path) || !apply) continue;
      await observe?.('write', path);
      await store.create(path, text);
      partitions.add(path);
    }
  }
  // Re-read every on-disk output through the production parser. Even a staged
  // file from an earlier attempt must agree on every field and session key.
  const converted: WorkoutFile[] = [];
  const verified = new Map<string, string>();
  for (const path of new Set([...partitions, ...expected.keys()])) {
    try {
      await observe?.('verify', path);
      const text = partitions.has(path) ? await read(path) : expected.get(path)!;
      converted.push(...parsePartition(csv, folder, path, text));
      verified.set(path, text);
    } catch (error) {
      throw new Error(path + ': ' + errorMessage(error));
    }
  }
  checkUniqueSessions(converted);
  const records = new Map(converted.map(file => [file.path, file.workout]));
  for (const file of files) {
    if (!identical(records.get(file.path), file.workout)) {
      throw new Error('CSV and JSON differ at ' + file.path + '. Reconcile both copies before retrying.');
    }
  }
  if (!committed && converted.length !== files.length) throw new Error('CSV contains additional records. Reconcile both copies before retrying.');

  const status = committed ? files.length ? 'resume' : 'current' : 'migrate';
  if (apply && status !== 'current') {
    await observe?.('beforeCommit', marker);
    const now = await store.list();
    if (!await store.checkFolder() || !identical(now, [...new Set([...paths, ...partitions])].sort())) {
      throw new Error('Journal file list changed. Stop writers and sync, then retry.');
    }
    for (const [path, original] of sources) {
      if (original !== await read(path)) throw new Error('Source changed: ' + path + '. Reconcile both copies before retrying.');
    }
    for (const [path, text] of verified) {
      if (text !== await read(path)) throw new Error('CSV changed: ' + path + '. Reconcile both copies before retrying.');
    }
    if (!committed) await store.create(marker, JSON.stringify({ version: 1, months }) + '\n');
    const confirmCommit = async (remaining: string[]) => {
      const current = await store.list();
      if (!identical(current, [marker, ...partitions, ...remaining].sort()) ||
          !identical(parseFormat(await read(marker)), months)) {
        throw new Error('Migration marker or file list changed. Preserve both copies and reconcile before retrying.');
      }
      for (const [path, text] of verified) {
        if (text !== await read(path)) throw new Error('CSV changed: ' + path + '. Preserve the legacy backup.');
      }
    };
    await observe?.('committed', marker);
    await confirmCommit(legacy);
    // Never archive a divergent legacy record, including a late sync update.
    // The lock coordinates imports. Sync and other writers must be paused.
    for (const [path, original] of sources) {
      const key = path.slice(prefix.length);
      const target = folder + '/' + backup + '/' + key;
      await observe?.('backup', path);
      if (original !== await read(path)) throw new Error('Source changed before archive: ' + path);
      if (!await store.exists(target)) await store.create(target, original);
      if (await read(target) !== original) throw new Error('Conflicting backup at ' + target + '. Preserve both copies and reconcile.');
      // Never unlink a live source path. A replacement between verification
      // and the move must remain recoverable, as must any later arrival.
      const pending = archive + '/' + makeId() + '.pending';
      await store.move(path, pending);
      if (await read(pending) !== original || await read(target) !== original) {
        if (!await store.exists(path)) await store.create(path, await read(pending));
        throw new Error('Source or backup changed during archival of ' + path + '. Preserve ' + pending + ' and reconcile.');
      }
      await store.remove(pending);
      await observe?.('archived', path);
    }
    await confirmCommit([]);
  }
  return {
    apply, status, folder, workouts: converted.length, sets: converted.reduce((n, file) => n + file.workout.sets.length, 0),
    partitions: verified.size, csvBytes: [...verified.values()].reduce((n, text) => n + encoder.encode(text).length, 0),
    legacyFiles: files.length, legacyBytes: [...sources.values()].reduce((n, original) => n + encoder.encode(original).length, 0),
    backup: folder + '/' + backup,
  };
}
