import { Buffer } from 'node:buffer';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { errorMessage, type WorkoutFile } from '../src/model.ts';
import { csvEngine } from '../src/quail.ts';
import { checkPartitions, checkUniqueSessions, formatPath, monthPath, parseFormat, parsePartition, storageFile } from '../src/repo/partitions.ts';
import { parseLegacyWorkout, serializeWorkoutCsvSync } from '../src/workout-csv.ts';
import { ensureDirectory, existingVaultFile, hasErrorCode, listWorkoutFiles, lockImportVault, readJournalFolder, resolveImportVaultRoot, writeNewFile } from './import-vault.ts';

export type Stage = 'discover' | 'read' | 'generate' | 'write' | 'verify' | 'beforeCommit' | 'committed' | 'backup' | 'archived';
type Observer = (stage: Stage, path: string) => void | Promise<void>;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

async function run(root: string, apply: boolean, observe?: Observer) {
  const folder = await readJournalFolder(root);
  const prefix = folder + '/Workouts/';
  const marker = formatPath(folder);
  const backup = 'Workouts-legacy-v1';
  const read = async (path: string) => readFile(await existingVaultFile(root, path));
  await observe?.('discover', prefix);
  const paths = await listWorkoutFiles(root, folder);
  const committed = paths.includes(marker);
  const physical = paths.filter(storageFile);
  const legacy = paths.filter(path => !storageFile(path));
  const months = committed ? parseFormat(decoder.decode(await read(marker))) : [];
  checkPartitions(folder, physical, months);
  const sources = new Map<string, Buffer>();
  const files: WorkoutFile[] = [];
  const groups = new Map<string, WorkoutFile[]>();
  for (const path of legacy) {
    try {
      await observe?.('read', path);
      const bytes = await read(path);
      const workout = parseLegacyWorkout(decoder.decode(bytes));
      sources.set(path, bytes);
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
    if (apply) await ensureDirectory(root, folder, 'Workouts');
    for (const [path, text] of expected) {
      if (partitions.has(path) || !apply) continue;
      await observe?.('write', path);
      await writeNewFile(join(root, path), text);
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
      const text = partitions.has(path) ? decoder.decode(await read(path)) : expected.get(path)!;
      converted.push(...parsePartition(csv, folder, path, text));
      verified.set(path, text);
    } catch (error) {
      throw new Error(path + ': ' + errorMessage(error));
    }
  }
  checkUniqueSessions(converted);
  const records = new Map(converted.map(file => [file.path, file.workout]));
  for (const file of files) {
    if (!isDeepStrictEqual(records.get(file.path), file.workout)) {
      throw new Error('CSV and JSON differ at ' + file.path + '. Reconcile both copies before retrying.');
    }
  }
  if (!committed && converted.length !== files.length) throw new Error('CSV contains additional records. Reconcile both copies before retrying.');

  const status = committed ? files.length ? 'resume' : 'current' : 'migrate';
  if (apply && status !== 'current') {
    await observe?.('beforeCommit', marker);
    const now = await listWorkoutFiles(root, folder);
    if (await readJournalFolder(root) !== folder || !isDeepStrictEqual(now, [...new Set([...paths, ...partitions])].sort())) {
      throw new Error('Journal file list changed. Stop writers and sync, then retry.');
    }
    for (const [path, bytes] of sources) {
      if (!bytes.equals(await read(path))) throw new Error('Source changed: ' + path + '. Reconcile both copies before retrying.');
    }
    for (const [path, text] of verified) {
      if (text !== decoder.decode(await read(path))) throw new Error('CSV changed: ' + path + '. Reconcile both copies before retrying.');
    }
    if (!committed) await writeNewFile(join(root, marker), JSON.stringify({ version: 1, months }) + '\n');
    const confirmCommit = async (remaining: string[]) => {
      const current = await listWorkoutFiles(root, folder);
      if (!isDeepStrictEqual(current, [marker, ...partitions, ...remaining].sort()) ||
          !isDeepStrictEqual(parseFormat(decoder.decode(await read(marker))), months)) {
        throw new Error('Migration marker or file list changed. Preserve both copies and reconcile before retrying.');
      }
      for (const [path, text] of verified) {
        if (text !== decoder.decode(await read(path))) throw new Error('CSV changed: ' + path + '. Preserve the legacy backup.');
      }
    };
    await observe?.('committed', marker);
    await confirmCommit(legacy);
    // Never archive a divergent legacy record, including a late sync update.
    // The lock coordinates imports. Sync and other writers must be paused.
    for (const [path, bytes] of sources) {
      const key = path.slice(prefix.length);
      const target = folder + '/' + backup + '/' + key;
      await ensureDirectory(root, folder, backup + (key.includes('/') ? '/' + key.slice(0, 4) : ''));
      const destination = join(root, target);
      try {
        await writeNewFile(destination, decoder.decode(bytes));
      } catch (error) {
        if (!hasErrorCode(error, 'EEXIST')) throw error;
      }
      await observe?.('backup', path);
      if (!(await lstat(destination)).isFile() || !(await read(target)).equals(bytes)) {
        throw new Error('Conflicting backup at ' + target + '. Preserve both files and reconcile manually.');
      }
      if (!(await read(path)).equals(bytes)) throw new Error('Source changed before archive: ' + path);
      await unlink(join(root, path));
      await observe?.('archived', path);
    }
    await confirmCommit([]);
  }
  return {
    apply, status, folder, workouts: converted.length, sets: converted.reduce((n, file) => n + file.workout.sets.length, 0),
    partitions: verified.size, csvBytes: [...verified.values()].reduce((n, text) => n + Buffer.byteLength(text), 0),
    legacyFiles: files.length, legacyBytes: [...sources.values()].reduce((n, bytes) => n + bytes.length, 0),
    backup: folder + '/' + backup,
  };
}

export async function migrate(vault: string, apply = false, observe?: Observer) {
  const root = await resolveImportVaultRoot(vault);
  if (!apply) return run(root, false, observe);
  const lock = await lockImportVault(root);
  if ('issue' in lock) throw new Error(lock.issue.message);
  try {
    return await run(root, true, observe);
  } finally {
    await lock.release();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: { vault: { type: 'string' }, apply: { type: 'boolean' } } });
    if (!values.vault?.trim()) throw new Error('Usage: npm run migrate -- --vault PATH [--apply]');
    process.stderr.write('Close all journal writers and pause sync on every device before applying. Keep an independent backup.\n');
    process.stdout.write(JSON.stringify(await migrate(values.vault, values.apply), null, 2) + '\n');
  } catch (error) {
    process.stderr.write('Migration stopped. ' + errorMessage(error) + '\n');
    process.exitCode = 1;
  }
}
