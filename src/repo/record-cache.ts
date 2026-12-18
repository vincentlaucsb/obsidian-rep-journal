import { PartitionIndex } from './partitions.ts';
import type { ExerciseNote, Workout, WorkoutFile } from '../model.ts';

export class ParsedRecords<T> {
  private readonly entries = new Map<string, { revision?: string; text?: string; value: T }>();

  retain(paths: readonly string[]): void {
    const present = new Set(paths);
    for (const path of this.entries.keys()) if (!present.has(path)) this.entries.delete(path);
  }

  async read(path: string, revision: string | undefined, readText: () => Promise<string>, parse: (text: string) => T): Promise<T> {
    const cached = this.entries.get(path);
    if (revision !== undefined && cached?.revision === revision) return cached.value;
    const text = await readText();
    // Mobile vaults may have no reliable revision. Compare the actual bytes before reusing a parse.
    const value = cached?.text === text ? cached.value : parse(text);
    this.entries.set(path, { revision, text: revision === undefined ? text : undefined, value });
    return value;
  }
}

export class LedgerRecordCache {
  readonly index = new PartitionIndex();
  readonly partitions = new ParsedRecords<WorkoutFile[]>();
  readonly workouts = new ParsedRecords<Workout>();
  readonly exercises = new ParsedRecords<ExerciseNote | null>();
}
