import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import process from 'node:process';
import { starterExercises } from '../src/catalog.ts';
import { readNote } from '../src/exercise-markdown.ts';
import { toCsv } from '../src/exports.ts';
import { parseSplitNote } from '../src/training-split.ts';
import { planWorkoutImport } from '../src/workout-import.ts';
import { parseWorkoutPlan } from '../src/workout-plan.ts';

const [command, file, ...extra] = process.argv.slice(2);
const read = (path: string) => readFile(path, 'utf8');
async function note(path: string) {
  const exercise = readNote(await read(path));
  if (!exercise) throw new Error('Include exercise YAML between --- lines and a set_ledger_id.');
  return exercise;
}
async function check() {
  if (!file) throw new Error('Use node check.mjs plan|split|note|import FILE [additional files].');
  if (command === 'note') return note(file);
  const text = await read(file);
  if (command === 'plan') {
    const notes = await Promise.all(extra.map(note));
    const result = parseWorkoutPlan(text, [...notes, ...starterExercises(notes)]);
    if (result.issues) throw new Error(result.issues.map(i => 'Line ' + i.line + ' — ' + i.message).join('\n'));
    return result.plan;
  }
  if (command === 'split') {
    const paths = extra.map(path => 'Rep Journal/Plans/' + basename(path));
    for (const path of extra) await read(path);
    const split = parseSplitNote('Rep Journal/Splits/' + basename(file), text, paths);
    if (split.issue) throw new Error(split.issue);
    return split;
  }
  if (command === 'import') {
    const result = await planWorkoutImport(JSON.parse(text), { workouts: [], exercises: [], issues: [] }, { uniqueSetIds: true });
    if (result.issues.length) throw new Error(result.issues.map(i => i.path + ' — ' + i.message).join('\n'));
    if (extra[0]) await writeFile(extra[0], toCsv({
      exercises: result.exercises.map(e => ({ ...e, path: e.name })),
      workouts: result.workouts.map(workout => ({ workout, path: workout.id })), issues: [],
    }), { flag: 'wx' });
    return { workouts: result.workouts.length, sets: result.workouts.reduce((n, w) => n + w.sets.length, 0) };
  }
  throw new Error('Choose plan, split, note or import.');
}

try { process.stdout.write(JSON.stringify(await check(), null, 2) + '\n'); }
catch (error) { process.stderr.write((error instanceof Error ? error.message : 'Validation failed') + '\n'); process.exitCode = 1; }
