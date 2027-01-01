import type { Filesystem } from '../vendor/history-cpp/index.mjs';
import { withDesktopJournalLock } from './desktop-journal-settings.ts';
import { isRecord } from './model.ts';
import type { LedgerVault } from './repo/vault-records.ts';

export interface MonthHost extends Filesystem {
  files(directory: string): Promise<string[]>;
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function conflict(): never {
  throw Object.assign(new Error('Workout CSV changed while saving. Refresh and retry.'), { code: 'conflict' });
}

export function mobileHost(vault: LedgerVault): MonthHost | undefined {
  const disk = vault.adapter;
  if (!disk.readBinary || !disk.writeBinary || !disk.mkdir) return;
  const write = async (path: string, bytes: Uint8Array) => {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (!await disk.exists(dir)) await disk.mkdir!(dir).catch(async error => {
        if (!await disk.exists(dir)) throw error;
      });
    }
    await disk.writeBinary!(path, new Uint8Array(bytes).buffer);
  };
  return {
    files: async path => await disk.exists(path) ? (await disk.list(path)).files.map(f => f.slice(path.length + 1)) : [],
    read: async path => await disk.exists(path) ? new Uint8Array(await disk.readBinary!(path)) : undefined,
    write,
    async create(path, bytes) {
      if (await disk.exists(path)) conflict();
      if (path.endsWith('.csv')) await vault.create(path, decoder.decode(bytes));
      else await write(path, bytes);
    },
    async replaceWorking(path, before, bytes) {
      if (!before) conflict();
      const verified = decoder.decode(before);
      const after = decoder.decode(bytes);
      await disk.process(path, current => {
        if (current !== verified) conflict();
        return after;
      });
    },
    rename: (a, b) => disk.rename(a, b),
    remove: path => disk.remove(path),
  };
}

export function desktopHost(fs: typeof import('node:fs/promises'), full: (path: string) => string,
  nonce: () => string, wait: (ms: number) => Promise<void>): MonthHost {
  const delays = [20, 40, 80, 160, 320, 640, 800];
  const code = (error: unknown) => isRecord(error) && typeof error.code === 'string' ? error.code : '';
  const missing = (error: unknown) => code(error) === 'ENOENT';
  async function check(path: string, create = false): Promise<boolean> {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = full(parts.slice(0, i).join('/'));
      if (create) await fs.mkdir(dir).catch((error: unknown) => { if (code(error) !== 'EEXIST') throw error; });
      try {
        if (!(await fs.lstat(dir)).isDirectory()) throw new Error('Expected a directory for ' + path);
      } catch (error) {
        if (missing(error)) return false;
        throw error;
      }
    }
    return true;
  }
  async function read(path: string) {
    if (!await check(path)) return;
    try {
      if (!(await fs.lstat(full(path))).isFile()) throw new Error('Expected a file at ' + path + '.');
      return await fs.readFile(full(path));
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  async function publish(path: string, previous: Uint8Array, bytes: Uint8Array) {
    const retries = path.endsWith('.csv') ? delays : [...delays, ...Array<number>(12).fill(500)];
    for (let i = 0; ; i++) {
      // A scanner may retain a handle on the previous temporary file. Write
      // the same prepared bytes to a fresh sibling without rerunning the edit.
      const temp = full(path) + '.' + nonce() + '.tmp';
      await fs.writeFile(temp, bytes, { flag: 'wx' });
      try {
        if (!(await fs.readFile(temp)).equals(bytes) || !(await read(path))?.equals(previous)) conflict();
        try { await fs.rename(temp, full(path)); return; }
        catch (error) {
          if (i >= retries.length || !['EPERM', 'EBUSY', 'EACCES'].includes(code(error))) throw error;
        }
      } finally { await fs.unlink(temp).catch(() => undefined); }
      await wait(retries[i]);
    }
  }
  async function create(path: string, data: Uint8Array) {
    await check(path, true);
    const temp = full(path) + '.' + nonce() + '.tmp';
    await fs.writeFile(temp, data, { flag: 'wx' });
    try { await fs.link(temp, full(path)); }
    finally { await fs.unlink(temp).catch(() => undefined); }
  }
  return {
    read, create, write: create,
    async files(dir) {
      return await check(dir + '/file') ? fs.readdir(full(dir)) : [];
    },
    async lock(path, run) {
      if (!await check(path)) throw new Error('Missing Workouts directory.');
      return withDesktopJournalLock(fs, full(path), path, undefined, delays, wait, run);
    },
    async replace(path, before, bytes) {
      if (!before) conflict();
      await publish(path, before, bytes);
    },
    rename: (a, b) => fs.rename(full(a), full(b)),
    remove: path => fs.unlink(full(path)),
  };
}
