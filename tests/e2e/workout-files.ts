import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseWorkoutCsv } from '../../src/workout-csv.ts';

export function monthFile(vault: string, date: string) {
  return join(vault, 'Rep Journal', 'Workouts', date.slice(0, 7) + '.csv');
}

export async function readMonth(vault: string, date: string) {
  return parseWorkoutCsv(await readFile(monthFile(vault, date), 'utf8'));
}

export async function readSession(vault: string, date: string, key = `${date.slice(0, 4)}/${date}-day.json`) {
  const file = (await readMonth(vault, date)).find(file => file.path === key);
  if (!file) throw new Error('Missing session ' + key);
  return file.workout;
}
