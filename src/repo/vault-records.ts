import type { DataAdapter, Vault } from 'obsidian';
import { isWorkoutFilePath } from '../journal-paths.ts';
import { errorMessage, parseWorkout, type WorkoutFile } from '../model.ts';

type Section = 'Exercises' | 'Workouts' | 'Exports';

export type LedgerVault = Pick<Vault, 'cachedRead' | 'create' | 'createFolder' | 'getAbstractFileByPath' |
  'getFileByPath' | 'getFolderByPath' | 'modify' | 'process'> & {
  adapter: Pick<DataAdapter, 'exists' | 'list' | 'process' | 'read' | 'write'> & Partial<Pick<DataAdapter, 'readBinary'>>;
};

export function isRecordPath(path: string, root: string, section: Section): boolean {
  return path.startsWith(`${root}/${section}/`);
}

export function uniqueRecords<T extends { path: string }>(records: T[], idFor: (record: T) => string, issues: string[]): T[] {
  const groups = new Map<string, T[]>();
  for (const record of records) {
    const id = idFor(record);
    const group = groups.get(id) ?? [];
    group.push(record);
    groups.set(id, group);
  }
  const result: T[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      result.push(group[0]);
    } else {
      issues.push(`Duplicate record ID in ${group.map((record) => record.path).join(', ')}`);
    }
  }
  return result;
}

export async function readRecords<T>(paths: string[], read: (path: string) => Promise<T | null>, issues: string[]): Promise<T[]> {
  const records: T[] = [];
  for (let start = 0; start < paths.length; start += 24) {
    const batch = paths.slice(start, start + 24);
    const results = await Promise.allSettled(batch.map(read));
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') {
        issues.push(`${batch[index]}: ${errorMessage(result.reason)}`);
      } else if (result.value !== null) {
        records.push(result.value);
      }
    }
  }
  return records;
}

export async function readChangedWorkoutFiles(root: string, paths: readonly string[], readText: (path: string) => Promise<string | undefined>) {
  const uniquePaths = [...new Set(paths)];
  const files: WorkoutFile[] = [];
  const unreadable: string[] = [];
  for (let start = 0; start < uniquePaths.length; start += 24) {
    const batch = uniquePaths.slice(start, start + 24);
    const results = await Promise.allSettled(batch.map(async (path) => {
      if (!isWorkoutFilePath(path, root)) throw new Error('Choose a file in the workout folder.');
      const text = await readText(path);
      return text === undefined ? undefined : { path, workout: parseWorkout(text) };
    }));
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') unreadable.push(batch[index]);
      else if (result.value) files.push(result.value);
    }
  }
  return { files, unreadable };
}

export async function ensureFolder(vault: LedgerVault, path: string): Promise<string> {
  let directory = '';
  for (const part of path.split('/')) {
    directory = directory ? `${directory}/${part}` : part;
    if (vault.getFolderByPath(directory)) continue;
    try {
      await vault.createFolder(directory);
    } catch (error: unknown) {
      if (!vault.getFolderByPath(directory)) throw error;
    }
  }
  return path;
}
