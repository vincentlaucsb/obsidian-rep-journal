import { lstat, readFile, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { errorMessage } from '../src/model.ts';
import { migrateWorkouts, needsMigration, type Observer } from '../src/repo/migrate.ts';
export type { Stage } from '../src/repo/migrate.ts';
import { ensureDirectory, existingVaultFile, hasErrorCode, listWorkoutFiles, lockImportVault, readJournalFolder, resolveImportVaultRoot, writeNewFile } from './import-vault.ts';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function run(root: string, folder: string, apply: boolean, observe?: Observer) {
  const read = async (path: string) => decoder.decode(await readFile(await existingVaultFile(root, path)));
  return migrateWorkouts({
    list: () => listWorkoutFiles(root, folder),
    checkFolder: async () => await readJournalFolder(root) === folder,
    read,
    async create(path, text) {
      await ensureDirectory(root, folder, path.slice(folder.length + 1, path.lastIndexOf('/')));
      await writeNewFile(join(root, path), text);
    },
    async exists(path) {
      try {
        await lstat(join(root, path));
        return true;
      } catch (error) {
        if (!hasErrorCode(error, 'ENOENT')) throw error;
        return false;
      }
    },
    move: (from, to) => rename(join(root, from), join(root, to)),
    remove: path => unlink(join(root, path)),
  }, folder, apply, observe);
}

async function withImportLock<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const lock = await lockImportVault(root);
  if ('issue' in lock) throw new Error(lock.issue.message);
  try {
    return await operation();
  } finally {
    await lock.release();
  }
}

export async function ensureMonthlyLocked(root: string, folder: string): Promise<void> {
  if (needsMigration(folder, await listWorkoutFiles(root, folder))) await run(root, folder, true);
}

export async function ensureMonthly(root: string, folder: string): Promise<void> {
  if (needsMigration(folder, await listWorkoutFiles(root, folder))) {
    await withImportLock(root, () => ensureMonthlyLocked(root, folder));
  }
}

export async function migrate(vault: string, apply = false, observe?: Observer) {
  const root = await resolveImportVaultRoot(vault);
  const execute = async () => run(root, await readJournalFolder(root), apply, observe);
  return apply ? withImportLock(root, execute) : execute();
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
