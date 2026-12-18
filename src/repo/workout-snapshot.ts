import { compareWorkouts, type LedgerData, type WorkoutFile } from '../model.ts';

export type RecordRevisions = Map<string, string | undefined>;

export interface DiskFileStat {
  dev: bigint;
  ino: bigint;
  ctimeNs: bigint;
  mtimeNs: bigint;
  size: bigint;
  isFile(): boolean;
}

export type StatDiskFile = (path: string) => Promise<DiskFileStat | undefined>;

export function diskFileRevision({ dev, ino, ctimeNs, mtimeNs, size }: DiskFileStat): string {
  return `${dev}:${ino}:${ctimeNs}:${mtimeNs}:${size}`;
}

export function ledgerWithCommittedWorkout(data: LedgerData, saved: WorkoutFile): LedgerData | undefined {
  if (data.issues.length) return;
  const workouts = data.workouts.filter(({ path }) => path !== saved.path);
  if (workouts.some(({ workout }) => workout.id === saved.workout.id)) return;
  workouts.push(saved);
  workouts.sort((a, b) => compareWorkouts(a.workout, b.workout));
  return { ...data, workouts };
}
