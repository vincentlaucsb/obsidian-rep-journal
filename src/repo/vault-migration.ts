import { errorMessage } from '../model.ts';
import { migrateWorkouts } from './migrate.ts';
import { ensureFolder, type LedgerVault } from './vault-records.ts';

// Views and the Obsidian CLI may open independent repositories in the same vault.
const active = new WeakMap<LedgerVault, Map<string, Promise<void>>>();

export function migrateVault(vault: LedgerVault, folder: string, list: () => Promise<string[]>,
  checkFolder: () => Promise<boolean>): Promise<void> {
  const migrations = active.get(vault) ?? new Map<string, Promise<void>>();
  const pending = migrations.get(folder);
  if (pending) return pending;
  active.set(vault, migrations);
  const disk = vault.adapter;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const read = async (path: string) => disk.readBinary ? decoder.decode(await disk.readBinary(path)) : disk.read(path);
  const migration = migrateWorkouts({
    list, read, checkFolder,
    async create(path, text) {
      await ensureFolder(vault, path.slice(0, path.lastIndexOf('/')));
      if (await disk.exists(path)) throw new Error('File appeared during migration: ' + path + '. Retry after syncing.');
      await vault.create(path, text);
    },
    exists: path => disk.exists(path),
    move: (from, to) => disk.rename(from, to),
    remove: path => disk.remove(path),
  }, folder, true).then(() => undefined, (error: unknown) => {
    throw new Error('Workout migration stopped. ' + errorMessage(error));
  }).finally(() => migrations.delete(folder));
  migrations.set(folder, migration);
  return migration;
}
