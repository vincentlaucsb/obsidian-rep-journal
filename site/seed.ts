import { starterExercises } from '../src/catalog.ts';
import { journalFolder } from '../src/journal-paths.ts';
import { localDate, makeId } from '../src/model.ts';
import { formatPath, logDay, updateMonth } from '../src/repo/partitions.ts';
import { monthWriter, writeExercise, type Vault } from './vault.ts';

export async function seed(now = new Date()): Promise<Vault> {
  const vault: Vault = { files: {}, measurementSystem: 'imperial', restTimerEnabled: true };
  vault.files[formatPath(journalFolder)] = JSON.stringify({ version: 1, months: [] });
  const bench = writeExercise(vault, starterExercises([])[0]);
  const date = localDate(now);
  await updateMonth(journalFolder, date, monthWriter(vault), files => logDay(journalFolder, date, files, {
    id: makeId(), exerciseId: bench.id, exerciseName: bench.name, warmup: false, reps: 8, load: { mode: 'weight', value: 135, unit: 'lb' },
  }));
  return vault;
}
