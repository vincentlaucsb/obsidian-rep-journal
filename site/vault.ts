import { stringify } from 'yaml';
import { progressExercises } from '../src/analytics.ts';
import { readNote } from '../src/exercise-markdown.ts';
import { automaticCsvFilename, exportSnapshotFilename, serializeExport, toCsv, workoutContext } from '../src/exports.ts';
import { exerciseFilename, journalFolder as root } from '../src/journal-paths.ts';
import { exerciseProgress, maxPlanBytes, prepareDaySet, prepareExerciseEdit, prepareStarter, prepareWorkoutEdit,
  readLogSetInput, workoutSaveResult, workoutStarters } from '../src/journal-workflow.ts';
import { changeWorkout, compareWorkouts, createWorkout, exerciseFrontmatter, localDate, makeId,
  type Exercise, type LedgerData } from '../src/model.ts';
import { csvEngine } from '../src/quail.ts';
import { addSession, checkUniqueSessions, editSession, logDay, parsePartition, updateMonth, type MonthWriter } from '../src/repo/partitions.ts';
import { DatedPlanRepository, PlanPickerRepository } from '../src/repo/plan-repository.ts';
import { createSplitRepository } from '../src/repo/split-repository.ts';
import { journalWeightUnit, type MeasurementSystem } from '../src/units.ts';
import { weeklyCardioReport } from '../src/weekly-cardio.ts';
import { parseWorkoutPlan } from '../src/workout-plan.ts';
import type { JournalAdapter } from '../standalone/app.ts';

export interface Vault {
  files: Record<string, string>;
  measurementSystem: MeasurementSystem;
  restTimerEnabled: boolean;
}
export const automaticPath = root + '/Exports/' + automaticCsvFilename;

export function monthWriter({ files }: Vault): MonthWriter {
  return async (path, update) => files[path] = update(files[path]);
}

export function writeExercise({ files }: Vault, exercise: Exercise, path?: string) {
  if (!path) {
    let i = 1;
    do { path = root + '/Exercises/' + exerciseFilename(exercise, i++); } while (path in files);
  }
  const text = '---\n' + stringify(exerciseFrontmatter(exercise)) + '---\n';
  const saved = readNote(text);
  if (!saved) throw new Error('Invalid exercise.');
  files[path] = text;
  return { ...saved, path };
}

export async function ledger({ files }: Vault): Promise<LedgerData> {
  const csv = await csvEngine();
  const data: LedgerData = { exercises: [], workouts: [], issues: [] };
  for (const [path, text] of Object.entries(files)) {
    if (path.startsWith(root + '/Exercises/')) {
      const exercise = readNote(text);
      if (!exercise) throw new Error('Invalid exercise note.');
      data.exercises.push({ ...exercise, path });
    } else if (path.startsWith(root + '/Workouts/') && path.endsWith('.csv')) {
      data.workouts.push(...parsePartition(csv, root, path, text));
    }
  }
  checkUniqueSessions(data.workouts);
  data.workouts.sort((a, b) => compareWorkouts(a.workout, b.workout));
  data.exercises.sort((a, b) => a.name.localeCompare(b.name));
  return data;
}

function resolvePlan(text: string, data: LedgerData) {
  const result = parseWorkoutPlan(text, data.exercises);
  return result.plan ? result : parseWorkoutPlan(text, progressExercises(data));
}

function newPlan(text: string, vault: Vault, data: LedgerData) {
  if (new TextEncoder().encode(text).length > maxPlanBytes) throw new Error('Use a plan up to 512 KiB.');
  const result = resolvePlan(text, data);
  if (result.issues) throw new Error(result.issues.map(i => 'Line ' + i.line + ' — ' + i.message).join('\n'));
  const name = result.plan.title?.slice(0, 96) || 'My plan';
  const paths = new Set(planPaths(vault).map(p => p.toLowerCase()));
  let path: string;
  let number = 1;
  do { path = root + '/Plans/' + exerciseFilename({ name }, number++); } while (paths.has(path.toLowerCase()));
  return { plan: result.plan, note: { path, title: path.slice(path.lastIndexOf('/') + 1, -3) } };
}

function planPaths(vault: Vault) {
  return Object.keys(vault.files).filter(path => path.startsWith(root + '/Plans/'));
}

export function splits(vault: Vault, today = localDate) {
  const { files } = vault;
  return createSplitRepository(root, {
    listNotes: async () => Object.keys(files),
    listPlanPaths: async () => planPaths(vault),
    readNote: async path => files[path],
    readState: async path => files[path],
    updateState: async (path, update) => { files[path] = update(files[path]); },
    createNote: async (path, markdown) => {
      if (path in files) throw new Error('Choose another split name.');
      files[path] = markdown;
    },
  }, today);
}

type Host = Pick<JournalAdapter, 'enablePopover' | 'drawWeeklyCardio' | 'drawStrengthChart' | 'drawWeeklyVolumeChart'>;
export function demoAdapter(initial: Vault, host: Host, commit: (vault: Vault) => Promise<void>, today = localDate) {
  let current = initial;
  let pending = Promise.resolve();
  // Publish an entire revision, including its derived CSV, only after a successful write.
  function change<T>(apply: (draft: Vault, data: LedgerData) => Promise<T> | T): Promise<T> {
    const result = pending.then(async () => {
      const draft = structuredClone(current);
      const saved = await apply(draft, await ledger(draft));
      draft.files[automaticPath] = toCsv(await ledger(draft));
      await commit(draft);
      current = draft;
      return saved;
    });
    pending = result.then(() => undefined, () => undefined);
    return result;
  }
  const unit = () => journalWeightUnit(current.measurementSystem);
  const adapter: JournalAdapter = {
    ...host, makeSetId: makeId,
    async loadJournal() {
      const snapshot = current;
      const data = await ledger(snapshot);
      const datedPlans = await new DatedPlanRepository(root).read(planPaths(snapshot), progressExercises(data), async path => snapshot.files[path]);
      return { ...data, datedPlans, starters: workoutStarters(data), today: today(), unit: journalWeightUnit(snapshot.measurementSystem),
        measurementSystem: snapshot.measurementSystem, restTimerEnabled: snapshot.restTimerEnabled, vaultKey: 'demo-v1' };
    },
    saveMeasurementSystem: value => change(draft => { draft.measurementSystem = value; }),
    saveRestTimerEnabled: value => change(draft => { draft.restTimerEnabled = value; }),
    async listPlans() {
      const snapshot = current;
      return new PlanPickerRepository(root).read(planPaths(snapshot), progressExercises(await ledger(snapshot)),
        path => ({ read: async () => snapshot.files[path] }));
    },
    async readPlan(path) {
      const text = current.files[path];
      const data = await ledger(current);
      return resolvePlan(text, data);
    },
    loadSplits: () => splits(current, today).load(),
    createSplit: input => change(draft => splits(draft, today).create(input)),
    saveSplit: input => change(draft => splits(draft, today).save(input)),
    saveSet: input => change(async (draft, data) => {
      const request = readLogSetInput(input, today());
      const set = prepareDaySet(data, request, unit(), draft.measurementSystem);
      const saved = await updateMonth(root, request.date, monthWriter(draft), files => logDay(root, request.date, files, set));
      return workoutSaveResult(data, saved, set.id);
    }),
    editWorkout: input => change(async (draft, data) => {
      const edit = prepareWorkoutEdit(data, input, today(), draft.measurementSystem);
      if ('replay' in edit) return workoutSaveResult(data, edit.replay);
      const saved = await updateMonth(root, edit.date, monthWriter(draft), files => {
        if (edit.original) return editSession(files, edit.original, edit.change);
        const workout = changeWorkout(createWorkout(edit.date), edit.change);
        if (edit.newWorkoutId) workout.id = edit.newWorkoutId;
        return addSession(root, files, workout);
      });
      return workoutSaveResult(data, saved);
    }),
    saveExercise: input => change((draft, data) => {
      const edit = prepareExerciseEdit(data, input, unit());
      return 'replay' in edit ? edit.replay : writeExercise(draft, edit.exercise, edit.original?.path);
    }),
    addStarter: id => change((draft, data) => {
      const result = prepareStarter(data, id);
      return result.existing ?? writeExercise(draft, result.starter);
    }),
    readProgress: async id => exerciseProgress(await ledger(current), id, unit(), current.measurementSystem),
    readWeeklyCardio: async week => weeklyCardioReport(await ledger(current), today(), week),
    prepareContext: async options => workoutContext(await ledger(current), options, unit()),
    refreshAutomaticCsv: () => change(() => undefined),
    saveExport: format => change((draft, data) => {
      const path = root + '/Exports/' + exportSnapshotFilename(format);
      draft.files[path] = serializeExport(data, format);
      return path;
    }),
  };
  return {
    adapter,
    async preview(text: string) {
      const snapshot = current;
      return newPlan(text, snapshot, await ledger(snapshot));
    },
    savePlan: (text: string) => change((draft, data) => {
      const { note } = newPlan(text, draft, data);
      draft.files[note.path] = text;
      return note;
    }),
  };
}
