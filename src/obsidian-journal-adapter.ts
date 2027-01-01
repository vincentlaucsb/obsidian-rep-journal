import { apply, isSupported } from '@oddbird/popover-polyfill/fn';
import type { TFile, Vault } from 'obsidian';
import type { JournalAdapter } from '../standalone/app.ts';
import { exactRepRecordIds, progressExercises } from './analytics.ts';
import { readContextOptions, serializeExport, workoutContext } from './exports.ts';
import {
  automaticWorkout, exerciseProgress, isWorkoutPlanPath, maxPlanBytes, prepareDaySet, prepareExerciseEdit, prepareLogSet, prepareStarter, prepareWorkoutEdit,
  readLogSetInput, workoutSaveResult, workoutStarters,
} from './journal-workflow.ts';
import { localDate, makeId, type ExerciseNote, type LedgerData, type WeightUnit, type WorkoutFile } from './model.ts';
import { DatedPlanRepository, isPlanYear, PlanPickerRepository } from './repo/plan-repository.ts';
import { createSplitRepository } from './repo/split-repository.ts';
import { diskFileRevision, ledgerWithCommittedWorkout, type StatDiskFile } from './repo/workout-snapshot.ts';
import type { LedgerRepository } from './repository.ts';
import { splitFolder } from './training-split.ts';
import { defaultMeasurementSystem, journalWeightUnit, type MeasurementSystem } from './units.ts';
import { parseWorkoutPlan } from './workout-plan.ts';
import { weeklyCardioReport } from './weekly-cardio.ts';

type JournalVault = Pick<Vault, 'getMarkdownFiles' | 'getFolderByPath' | 'getFileByPath' | 'cachedRead'> & Partial<Pick<Vault, 'create'>> & {
  adapter: Pick<Vault['adapter'], 'read'> & Partial<Pick<Vault['adapter'], 'exists' | 'list' | 'mkdir' | 'process' | 'stat' | 'write'>>;
};
type JournalRepository = Pick<LedgerRepository, 'root' | 'read' | 'readExercises' | 'readOpenExercise' | 'readAutomaticSessions' | 'appendOpenWorkout' | 'readWorkoutFiles' | 'saveWorkout' | 'saveDaySet' | 'saveExercise' | 'saveStarter' |
  'writeExport' | 'refreshAutomaticCsv' | 'history'>;

export function createObsidianJournalAdapter(
  vault: JournalVault,
  repository: JournalRepository,
  options: {
    vaultKey: string;
    statFile?: StatDiskFile;
    deferHistoryRead?: () => Promise<void>;
    weightUnit: () => WeightUnit;
    measurementSystem?: () => Promise<MeasurementSystem>;
    displaySettings?: () => Promise<{ measurementSystem: MeasurementSystem; restTimerEnabled: boolean }>;
    reportExportError: (error: unknown) => void;
    openExerciseNote: NonNullable<JournalAdapter['openExerciseNote']>;
    writeSplitState?: (path: string, update: (text: string | undefined) => string) => Promise<void>;
    watchSplits?: JournalAdapter['watchSplits'];
  },
): JournalAdapter & { recordChanged(path: string): void } {
  const measurementSystem = options.measurementSystem ?? (() => Promise.resolve(defaultMeasurementSystem(options.weightUnit())));
  const deferHistoryRead = options.deferHistoryRead ?? (() => new Promise<void>((resolve) => window.setTimeout(resolve, 0)));
  let writes: Promise<unknown> = Promise.resolve();
  let ledger: LedgerData | undefined;
  let knownExercises: ExerciseNote[] = [];
  let setVersion = 0;
  let setHistory: Promise<LedgerData> | undefined;
  let scan = 0;
  let event = 0;
  const changes = new Map<string, number>();
  function beginScan() {
    const version = ++scan;
    const started = event;
    return (data?: LedgerData) => {
      if (version !== scan) return;
      ledger = data;
      if (data) knownExercises = data.exercises;
      for (const [path, changed] of changes) if (changed <= started) changes.delete(path);
    };
  }
  async function remember(read: (version: number) => Promise<LedgerData>): Promise<LedgerData> {
    const accept = beginScan();
    try {
      const data = await read(scan);
      accept(data);
      return data;
    } catch (error) {
      accept();
      throw error;
    }
  }
  function rememberSave(data: LedgerData, saved: WorkoutFile) {
    ++scan;
    ledger = ledgerWithCommittedWorkout(data, saved);
  }
  const plans = new DatedPlanRepository(repository.root);
  const planPicker = new PlanPickerRepository(repository.root);
  const splitDirectory = splitFolder(repository.root);
  const disk = vault.adapter;
  const planPaths = () => vault.getMarkdownFiles().map(({ path }) => path).filter((path) => isWorkoutPlanPath(path, repository.root));
  async function ensureSplitDirectory() {
    if (!disk.exists || !disk.mkdir) throw new Error('Cannot create training splits in this vault.');
    const parts = splitDirectory.split('/');
    for (let index = 1; index <= parts.length; index++) {
      const path = parts.slice(0, index).join('/');
      if (await disk.exists(path)) continue;
      try {
        await disk.mkdir(path);
      } catch (error) {
        if (!await disk.exists(path)) throw error;
      }
    }
  }
  const splits = createSplitRepository(repository.root, {
    async listNotes() {
      if (!disk.list || !await disk.exists?.(splitDirectory)) return [];
      return (await disk.list(splitDirectory)).files;
    },
    listPlanPaths: async () => planPaths(),
    async readNote(path) {
      const stat = await disk.stat?.(path);
      if (stat && stat.size > maxPlanBytes) throw new Error('The split file is too large to open.');
      return disk.read(path);
    },
    async readState(path) {
      if (await disk.exists?.(path)) return disk.read(path);
    },
    async updateState(path, update) {
      await ensureSplitDirectory();
      if (options.writeSplitState) return options.writeSplitState(path, update);
      if (!disk.exists || !disk.process || !disk.write) throw new Error('Cannot save the training split rotation.');
      if (await disk.exists(path)) await disk.process(path, update);
      else await disk.write(path, update(undefined));
    },
    async createNote(path, markdown) {
      await ensureSplitDirectory();
      if (!vault.create) throw new Error('Cannot create the training split note.');
      if (await disk.exists?.(path)) throw new Error('A split with that filename already exists. Choose another name.');
      await vault.create(path, markdown);
    },
  });
  const updateAutomaticCsv = (workout?: Parameters<JournalRepository['refreshAutomaticCsv']>[0]): Promise<void> =>
    repository.refreshAutomaticCsv(workout).catch(options.reportExportError);

  function write<T>(apply: () => Promise<T>): Promise<T> {
    const pending = writes.catch(() => undefined).then(apply);
    writes = pending;
    return pending;
  }

  function checkHistoryAfterSet(saved: WorkoutFile) {
    setVersion++;
    setHistory ??= (async () => {
      for (;;) {
        await deferHistoryRead();
        const version = setVersion;
        try {
          const data = await remember(() => repository.read());
          if (version === setVersion) return data;
        } catch (error: unknown) {
          if (version === setVersion) throw error;
        }
      }
    })().finally(() => { setHistory = undefined; });
    const reading = setHistory;
    void updateAutomaticCsv({ reading });
    const checkedRecords = reading.then((fresh) => {
      if (fresh.issues.length) throw new Error(fresh.issues[0]);
      return exactRepRecordIds(fresh.workouts.map(({ workout }) => workout));
    });
    void checkedRecords.catch(() => undefined);
    return { ...saved, checkedRecords };
  }

  async function appendToOpenSession(request: ReturnType<typeof readLogSetInput>, unit: WeightUnit, system: MeasurementSystem | undefined, now: Date) {
    const data = ledger;
    if (!request.isToday || !request.workoutId || !data || data.issues.length) return;
    const target = data.workouts.find(({ workout }) => workout.id === request.workoutId && workout.date === request.date);
    const exercise = data.exercises.find(({ id }) => id === request.exerciseId);
    if (!target || !exercise) return;
    const started = event;
    const workouts = request.automaticSession ? await repository.readAutomaticSessions(request.date) : [target];
    const live = await repository.readOpenExercise(data.exercises, exercise);
    if (!live || [...changes].some(([path, changed]) =>
      (path !== exercise.path && path.startsWith(repository.root + '/Exercises/')) ||
      (request.automaticSession && changed > started && path !== target.path && path.slice(path.lastIndexOf('/') + 1).startsWith(request.date)))) return;
    const prepared = prepareLogSet({ workouts, exercises: [live], issues: [] }, request, unit, system, now);
    if ('replay' in prepared || !prepared.original) return;
    // An explicit append can merge with concurrent edits to the same session.
    // Automatic routing also depends on whether the session is still active.
    const original = prepared.original;
    const saved = request.automaticSession ? await repository.appendOpenWorkout(original, prepared.set, (current) =>
      automaticWorkout(workouts.map((file) => file === original ? current : file.workout), request.date, now, request.workoutId)?.id === current.id)
      : await repository.saveWorkout(request.date, { kind: 'add', set: prepared.set }, original);
    if (!saved) return;

    rememberSave(data, saved);
    return checkHistoryAfterSet(saved);
  }

  async function inspectPlan(file: TFile) {
    const { path } = file;
    const stat = await options.statFile?.(path).catch(() => undefined);
    const disk = stat?.isFile() ? stat : undefined;
    return {
      size: disk?.size ?? file.stat.size,
      revision: disk && diskFileRevision(disk),
      read: () => vault.adapter.read(path),
    };
  }

  return {
    fileHistory: repository.history && (async input => {
      const result = await repository.history!.fileHistory(input);
      if (result.restored) {
        ledger = undefined;
        await updateAutomaticCsv();
      }
      return result;
    }),
    recordChanged(path) {
      if (path.startsWith(repository.root + '/Workouts/') && path.endsWith('.csv')) repository.history?.observe();
      if (scan && ((path.startsWith(repository.root + '/Workouts/') && /\.(?:json|csv|rj)$/i.test(path)) ||
        (path.startsWith(repository.root + '/Exercises/') && path.endsWith('.md')))) {
        changes.set(path, ++event);
      }
    },
    async loadJournal(refreshCsv = false, preview) {
      const date = localDate();
      const settings = options.displaySettings?.() ?? measurementSystem().then(system => ({ measurementSystem: system, restTimerEnabled: true }));
      // Both branches await these settings, including when the vault scan fails first.
      void settings.catch(() => undefined);
      const reading = remember((version) => repository.read({ todayPreview: preview ? {
        date, show: async (today) => {
          const display = await settings;
          if (version === scan) {
            ledger = today;
            knownExercises = today.exercises;
            preview({ ...today, datedPlans: [], starters: workoutStarters(today), today: date,
              unit: journalWeightUnit(display.measurementSystem), ...display, vaultKey: options.vaultKey });
            await deferHistoryRead();
          }
        },
      } : undefined }));
      if (refreshCsv) void updateAutomaticCsv({ reading });
      const data = await reading;
      const plansFolder = vault.getFolderByPath(`${repository.root}/Plans`);
      const paths = plansFolder?.children.flatMap(({ name, path }) =>
        isPlanYear(name) ? vault.getFolderByPath(path)?.children.map(({ path }) => path) ?? [] : []) ?? [];
      const datedPlans = await plans.read(paths, progressExercises(data), async (path) => {
        const file = vault.getFileByPath(path);
        if (file && file.stat.size <= maxPlanBytes) return vault.cachedRead(file);
      });
      const display = await settings;
      return { ...data, datedPlans, starters: workoutStarters(data), today: localDate(), unit: journalWeightUnit(display.measurementSystem), ...display, vaultKey: options.vaultKey };
    },
    async enablePopover() {
      if (!isSupported()) apply();
    },
    async listPlans() {
      const exercises = await repository.readExercises();
      return planPicker.read(planPaths(), exercises, async (path) => {
        const file = vault.getFileByPath(path);
        if (!file) return;
        const plan = await inspectPlan(file);
        if (plan.size <= maxPlanBytes) return plan;
      });
    },
    loadSplits: () => splits.load(),
    createSplit: (draft) => write(() => splits.create(draft)),
    saveSplit: (command) => write(() => splits.save(command)),
    watchSplits: options.watchSplits,
    async readPlan(path) {
      const note = vault.getFileByPath(path);
      if (!note || note.extension.toLowerCase() !== 'md') throw new Error('The workout plan note is no longer available.');
      const plan = await inspectPlan(note);
      if (plan.size > maxPlanBytes) throw new Error('The plan is too large to open.');
      const [markdown, exercises] = await Promise.all([plan.read(), repository.readExercises()]);
      const result = parseWorkoutPlan(markdown, exercises);
      if (result.plan) return result;
      return parseWorkoutPlan(markdown, progressExercises(await repository.read({ fresh: true })));
    },
    makeSetId: makeId,
    readWorkoutFiles: (paths) => repository.readWorkoutFiles(paths),
    saveSet(input, unit, firstAttempt) {
      return write(async () => {
        const now = new Date();
        const request = readLogSetInput(input, localDate(now));
        const system = request.units ? undefined : options.measurementSystem ? await measurementSystem() : defaultMeasurementSystem(unit);
        if (request.dayLog) {
          const issues: string[] = [];
          const known = knownExercises.find(({ id }) => id === request.exerciseId);
          const live = known && await repository.readOpenExercise(knownExercises, known);
          const exercises = live ? [live] : await repository.readExercises(issues);
          if (!live && !issues.length) knownExercises = exercises;
          const set = prepareDaySet({ exercises, issues }, request, unit, system, now);
          const saved = await repository.saveDaySet(request.date, set);
          ++scan;
          ledger = undefined;
          return checkHistoryAfterSet(saved);
        }
        if (firstAttempt) {
          const saved = await appendToOpenSession(request, unit, system, now);
          if (saved) return saved;
        }
        const accept = beginScan();
        const data = await repository.read();
        accept(data);
        const prepared = prepareLogSet(data, request, unit, system, now);
        if ('replay' in prepared) return workoutSaveResult(data, prepared.replay);
        const saved = await repository.saveWorkout(request.date, { kind: 'add', set: prepared.set }, prepared.original);
        rememberSave(data, saved);
        void updateAutomaticCsv('cached');
        return workoutSaveResult(data, saved, prepared.set.id);
      });
    },
    editWorkout(input) {
      return write(async () => {
        const accept = beginScan();
        const data = await repository.read();
        accept(data);
        const prepared = prepareWorkoutEdit(data, input, localDate(), await measurementSystem());
        if ('replay' in prepared) return workoutSaveResult(data, prepared.replay);
        const saved = await repository.saveWorkout(prepared.date, prepared.change, prepared.original, prepared.newWorkoutId);
        rememberSave(data, saved);
        void updateAutomaticCsv('cached');
        return workoutSaveResult(data, saved);
      });
    },
    saveExercise(input, unit) {
      return write(async () => {
        const prepared = prepareExerciseEdit(await repository.read(), input, unit);
        if ('replay' in prepared) return prepared.replay;
        const saved = await repository.saveExercise(prepared.exercise, prepared.original, prepared.exercise.id);
        void updateAutomaticCsv();
        return saved;
      });
    },
    addStarter(id) {
      return write(async () => {
        const prepared = prepareStarter(await repository.read(), id);
        if (prepared.existing) return prepared.existing;
        const saved = await repository.saveStarter(prepared.starter);
        void updateAutomaticCsv();
        return saved;
      });
    },
    async readWeeklyCardio(week) {
      const data = await repository.read({ fresh: true });
      return weeklyCardioReport(data, localDate(), week);
    },
    async readProgress(exerciseId) {
      const system = await measurementSystem();
      return exerciseProgress(await repository.read(), exerciseId, journalWeightUnit(system), system);
    },
    saveExport(format) {
      return write(async () => repository.writeExport(format, serializeExport(await repository.read(), format)));
    },
    refreshAutomaticCsv: () => repository.refreshAutomaticCsv(),
    async prepareContext(input) {
      const context = readContextOptions(input);
      return workoutContext(await repository.read(), context, journalWeightUnit(await measurementSystem()));
    },
    openExerciseNote: options.openExerciseNote,
  };
}
