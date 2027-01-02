import { journalSettingsFile, parseJournalSettings } from './journal-paths.ts';
import { isRecord } from './model.ts';
import { diskFileRevision } from './repo/workout-snapshot.ts';

// Match the backoff for workout and export replacement in the standalone vault.
const sharingRetryDelays = [20, 40, 80, 160, 320, 640, 800];
const csvLockRetryDelays = [...sharingRetryDelays, ...new Array<number>(60).fill(500)];
export const automaticCsvLockTarget = '.rep-journal-csv';

type DesktopLockFs = Pick<typeof import('node:fs/promises'), 'open' | 'unlink'>;
type DesktopWait = (delay: number) => Promise<void>;

export async function withDesktopJournalLock<T>(fs: DesktopLockFs, path: string, label: string, lockError: string | undefined,
  retryDelays: readonly number[], wait: DesktopWait, run: () => Promise<T>): Promise<T> {
  const lockPath = `${path}.lock`;
  async function acquire() {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fs.open(lockPath, 'wx');
      } catch (error: unknown) {
        if (!isRecord(error) || error.code !== 'EEXIST') throw error;
        const delay = retryDelays[attempt];
        if (delay === undefined) {
          throw new Error(lockError ?? `${label} is being saved. If the error persists after closing Obsidian and stopping the standalone server, ` +
            `remove ${label}.lock from the vault and try again.`);
        }
        await wait(delay);
      }
    }
  }
  const lock = await acquire();
  try {
    await lock.close();
    return await run();
  } finally {
    await fs.unlink(lockPath);
  }
}

export function withDesktopAutomaticCsvLock<T>(fs: DesktopLockFs, path: string, wait: DesktopWait, run: () => Promise<T>): Promise<T> {
  return withDesktopJournalLock(fs, path, automaticCsvLockTarget,
    `The automatic CSV is being updated. If the error persists after closing Obsidian and stopping the standalone server, remove ${automaticCsvLockTarget}.lock at the vault root and retry.`,
    csvLockRetryDelays, wait, run);
}

export async function writeDesktopJournalSettings(
  fs: Pick<typeof import('node:fs/promises'), 'open' | 'lstat' | 'readFile' | 'rename' | 'unlink'>,
  path: string, changes: Record<string, unknown>, nonce: string, wait: (delay: number) => Promise<void>,
): Promise<void> {
  await updateDesktopJournalFile(fs, path, {
    label: journalSettingsFile,
    lockError: 'Journal settings are being saved. If the error persists after closing Obsidian and stopping the standalone server, ' +
      `remove ${journalSettingsFile}.lock at the vault root and try again.`,
  }, nonce, wait, (text) =>
    `${JSON.stringify({ ...(text === undefined ? {} : parseJournalSettings(text)), ...changes }, null, 2)}\n`);
}

export async function updateDesktopJournalFile(
  fs: Pick<typeof import('node:fs/promises'), 'open' | 'lstat' | 'readFile' | 'rename' | 'unlink'>,
  path: string, { label, lockError, waitForLock }: { label: string; lockError?: string; waitForLock?: boolean }, nonce: string, wait: (delay: number) => Promise<void>,
  update: (text: string | undefined) => string,
): Promise<string> {
  const temporary = `${path}.${nonce}.tmp`;
  const statDestination = () => fs.lstat(path, { bigint: true }).catch((error: unknown) => {
    if (isRecord(error) && error.code === 'ENOENT') return;
    throw error;
  });
  return withDesktopJournalLock(fs, path, label, lockError, waitForLock ? sharingRetryDelays : [], wait, async () => {
    for (let attempt = 0; ; attempt++) {
      // An editor or sync tool may update the file while Windows denies a rename.
      const stat = await statDestination();
      if (stat && !stat.isFile()) throw new Error(`Expected a file at ${label}.`);
      const before = stat ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.readFile(path)) : undefined;
      const after = update(before);
      if (before === after) return after;
      const staging = await fs.open(temporary, 'wx');
      try {
        try {
          await staging.writeFile(after);
        } finally {
          await staging.close();
        }
        const current = await statDestination();
        if ((current && diskFileRevision(current)) !== (stat && diskFileRevision(stat))) {
          if (attempt >= sharingRetryDelays.length) throw new Error(`${label} changed while saving. Refresh and try again.`);
          continue;
        }
        try {
          await fs.rename(temporary, path);
          return after;
        } catch (error: unknown) {
          const delay = sharingRetryDelays[attempt];
          if (delay === undefined || !isRecord(error) || (error.code !== 'EBUSY' && error.code !== 'EPERM' && error.code !== 'EACCES')) {
            throw error;
          }
          await wait(delay);
        }
      } finally {
        await fs.unlink(temporary).catch(() => undefined);
      }
    }
  });
}
