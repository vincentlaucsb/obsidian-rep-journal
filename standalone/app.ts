import { mount, unmount } from 'svelte';
import PlanView from './PlanView.svelte';
import type { RenderPlanMarkdown } from './plan-view.ts';
import type { BarChartOptions, LineChartOptions } from 'svgplot-wasm';
import { exactRepRecordIds } from '../src/analytics.ts';
import { ProgressIndex } from '../src/progress-index.ts';
import { compareWorkouts, describeDistance, describeElevationGain, describeWeight, distanceUnits, elevationUnits, localDate, makeDaySetId, setMeasurements,
  type ExerciseChoice, type ExerciseNote, type ExerciseTag, type LedgerData, type LoadMode, type Measurement, type TagGroup,
  type WeightUnit, type Workout, type WorkoutFile, type WorkoutSet } from '../src/model.ts';
import type { ContextOptions, ExportFormat } from '../src/exports.ts';
import type { exerciseProgress, ExerciseEditInput, LogSetInput, PlanNote, WorkoutEditInput, WorkoutSaveResult } from '../src/journal-workflow.ts';
import { WorkoutDays, setsOnDay, type DaySet } from './workout-days.ts';
import type { DatedPlanNote } from '../src/repo/plan-repository.ts';
import type { parseWorkoutPlan } from '../src/workout-plan.ts';
import { currentSplit, splitExpectation, type SplitCommand, type SplitDraft, type SplitNote, type SplitSnapshot } from '../src/training-split.ts';
import { WorkoutNoteDrafts } from './drafts.js';
import { createExportScreen } from './export-screen.ts';
import { lucideIcon } from './icons.js';
import { plannedExercise, PlanUses, type PlanUse } from './plan-uses.ts';
import { renderSplitBuilder, renderSplitCard, renderSplitMenu, type SplitBuilder } from './split-screen.ts';
import { mountStrengthChart } from './strength-chart.js';
import { currentWeekReport, weeklyCardioReport, type WeeklyCardioReport } from '../src/weekly-cardio.ts';
import { createWeeklySummary, type DrawWeeklyCardio } from './weekly-cardio.ts';
import { mountWeeklyVolumeChart, type WeeklyVolumeMetric } from './weekly-volume-chart.ts';
import { convertDistance, convertWeight, displayUnits, entryUnits, isMeasurementSystem, journalWeightUnit, type MeasurementSystem, type MeasurementUnits } from '../src/units.ts';

type JournalData = LedgerData & { unreadable?: string[]; unreadableMonths?: string[]; starters: ExerciseChoice[]; today: string; unit: WeightUnit; measurementSystem: MeasurementSystem; restTimerEnabled: boolean; vaultKey: string; datedPlans: DatedPlanNote[] };

export interface JournalAdapter {
  fileHistory?: import('../src/month-history.ts').HistoryRequest;
  mountSyncIndicator?(nav: HTMLElement): () => void;
  watchWorkoutFiles?(onChange: (paths: string[] | null) => Promise<void>): () => void;
  readWorkoutFiles?(paths: string[] | null): Promise<{ files: WorkoutFile[]; unreadable: string[]; unreadableMonths?: string[] }>;
  watchSplits?(refresh: () => void): () => void;
  renderPlanMarkdown?: RenderPlanMarkdown;
  loadJournal(refreshCsv?: boolean, openToday?: (today: JournalData) => void): Promise<JournalData>;
  saveMeasurementSystem?(system: MeasurementSystem): Promise<void>;
  saveRestTimerEnabled?(enabled: boolean): Promise<void>;
  enablePopover(): Promise<void>;
  listPlans(): Promise<PlanNote[]>;
  loadSplits(): Promise<SplitSnapshot>;
  createSplit(draft: SplitDraft): Promise<SplitSnapshot>;
  saveSplit(command: SplitCommand): Promise<SplitSnapshot>;
  readPlan(path: string): Promise<ReturnType<typeof parseWorkoutPlan>>;
  makeSetId(): string;
  saveSet(input: LogSetInput, unit: WeightUnit, firstAttempt?: boolean): Promise<WorkoutSaveResult & {
    checkedRecords?: Promise<Record<string, string[]>>;
  }>;
  editWorkout(input: WorkoutEditInput): Promise<WorkoutSaveResult>;
  saveExercise(input: ExerciseEditInput, unit: WeightUnit): Promise<ExerciseNote>;
  addStarter(id: string): Promise<ExerciseNote>;
  readProgress(exerciseId: string | null): Promise<ReturnType<typeof exerciseProgress>>;
  readWeeklyCardio(week?: string): Promise<WeeklyCardioReport>;
  drawWeeklyCardio?: DrawWeeklyCardio;
  drawStrengthChart?(host: HTMLElement, options: LineChartOptions): Promise<SVGSVGElement>;
  drawWeeklyVolumeChart?(host: HTMLElement, options: BarChartOptions): Promise<SVGSVGElement>;
  saveExport(format: ExportFormat): Promise<string>;
  refreshAutomaticCsv(): Promise<void>;
  readAutomaticCsvError?(): Promise<string | undefined>;
  prepareContext(options: ContextOptions): Promise<string>;
  openExerciseNote?(exercise: ExerciseNote): void;
}

export interface MountedJournal {
  interactive: Promise<void>;
  ready: Promise<void>;
  showToday(): Promise<void>;
  openProgress(exerciseId?: string): Promise<void>;
  openExport(): Promise<void>;
  openPlan(file: PlanNote, start?: boolean): Promise<void>;
  reload(force?: boolean): Promise<void>;
  usesManualPlan(path: string): boolean;
  refreshVaultNotes(): Promise<void>;
  refreshWorkoutFiles(paths: string[] | null): Promise<void>;
  setMeasurementSystem(system: MeasurementSystem): void;
  setRestTimerEnabled(enabled: boolean): void;
  dispose(): void;
}

export type CreateJournalElement = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag) => HTMLElementTagNameMap[Tag];

type Screen = 'log' | 'calendar' | 'plans' | 'plan' | 'entry' | 'edit-set' | 'exercises' | 'edit-exercise' | 'weekly' | 'progress' | 'export' | 'settings';
type EditorOrigin = 'exercises' | 'progress' | 'entry';
type ProgressReport = Awaited<ReturnType<JournalAdapter['readProgress']>>;
type SetInputs = LogSetInput['values'];
type ExistingWorkoutChange = Extract<WorkoutEditInput, { workoutId: string }>['change'];
type Attributes = Record<string, string | number | undefined>;
type Action = () => void | Promise<void>;
type ReviewedPlan = PlanNote & { result?: ReturnType<typeof parseWorkoutPlan>; error?: string; splitAttempt?: string };
type Picker = { search: string; tags: Set<string> };
type Suggestion = { rank: number; label: string; status: 'next' | 'planned' };

interface Entry {
  loggedAt?: string;
  attempted?: boolean;
  exerciseId?: string;
  setId: string;
  planUse?: PlanUse;
  date: string;
  selectedDate: boolean;
  picker: Picker;
}

interface JournalState {
  journal: JournalData | null;
  date: string | null;
  screen: Screen;
  review: ReviewedPlan | null;
  saving: boolean;
  calendarMonth: Date;
  plans?: PlanNote[];
  planError?: string;
  entry?: Entry;
  setEditor?: { session: Workout; set: WorkoutSet; name: string; setNumber: number };
  exerciseEditor?: { exercise: ExerciseNote | null; id: string; unit: WeightUnit; from: EditorOrigin; initialName: string };
  exerciseSearch?: string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('The journal view is not ready.');
  return value;
}

function inputFor(form: HTMLFormElement, measurement: string): HTMLInputElement {
  const control = form.querySelector<HTMLInputElement>(`input[name="${measurement}"]`);
  if (!control) throw new Error(`Missing measurement field: ${measurement}`);
  return control;
}

export function mountJournal(root: HTMLElement, adapter: JournalAdapter, createElement: CreateJournalElement): MountedJournal {
  const document = root.ownerDocument;
  const hostWindow = required(document.defaultView);
  const standalone = root.classList.contains('rep-journal-standalone');
  let mounted = true;
  let refreshVersion = 0;
  let loadingHistory = false;
  let historyError: string | undefined;
  let markInteractive!: () => void;
  const interactive = new Promise<void>((resolve) => { markInteractive = resolve; });
  let showTodayPending = false;
  let vaultNotesRefreshPending = false;
  let vaultNotesRefreshRunning = false;
  let updateExerciseList: (() => void) | undefined;
  let updateEntryAfterLoad: (() => void) | undefined;
  const exercisesSavedDuringLoad = new Map<string, ExerciseNote>();
  let updateCalendarWorkouts: (() => void) | undefined;
  let progressIndex: ProgressIndex | undefined;
  let weeklyVersion = 0;
  let weekly: { week?: string; report?: WeeklyCardioReport; error?: string; loading?: boolean } = {};
  let disposeWeeklySummary: (() => void) | undefined;
  let planPickerVersion = 0;
  let disposeStrengthChart: (() => void) | undefined;
  let disposeWeeklyVolumeChart: (() => void) | undefined;
  let disposePlanView: (() => void) | undefined;
  let disposeEntryNotes: (() => void) | undefined;
  let disposeExportScreen: (() => void) | undefined;
  let toastTimer: number | undefined;
  let personalRecordSetIds: Record<string, string[]> = {};
  const visibleSets = new Map<HTMLElement, DaySet>();
  let restoredPlanUses: Promise<PlanUses> | undefined;
  let planUses: PlanUses;
  let splits: SplitSnapshot = { notes: [], state: null };
  let splitDraft: SplitBuilder | undefined;
  let splitError = '';
  let splitBusy = false;
  let splitReadVersion = 0;
  let splitPlan: { attempt: string; path: string; plan: NonNullable<ReturnType<typeof parseWorkoutPlan>['plan']> } | undefined;
  let splitPlanLoading: string | undefined;
  let navigationVersion = 0;
  let midnightTimer: number | undefined;
  let restTick: number | undefined;
  const restTimer = el('span', { class: 'rest-timer secondary', role: 'timer', 'aria-live': 'off', hidden: '' });
  root.classList.add('rep-journal-modern');
  const state: JournalState = {
    journal: null, date: null, screen: 'log', review: null, saving: false,
    calendarMonth: new Date(),
  };
  const journalData = () => required(state.journal);
  const drawStrengthChart = adapter.drawStrengthChart?.bind(adapter);
  const drawWeeklyCardio = adapter.drawWeeklyCardio?.bind(adapter);
  const weeklySummary = createWeeklySummary(createElement);
  const drawWeeklyVolumeChart = adapter.drawWeeklyVolumeChart?.bind(adapter);
  const weeklyVolumeMetrics = new Map<string, WeeklyVolumeMetric>();
  const selectedVolumeWeeks = new Map<string, string>();
  const progress: Picker & { report: ProgressReport | null; exerciseId: string | null; workout: Workout | null; error: string } =
    { report: null, exerciseId: null, workout: null, search: '', tags: new Set(), error: '' };
  const exportScreen = createExportScreen({
    el, button,
    saveExport: (format) => adapter.saveExport(format),
    refreshAutomaticCsv: () => adapter.refreshAutomaticCsv(),
    readAutomaticCsvError: adapter.readAutomaticCsvError?.bind(adapter),
    prepareContext: (options) => adapter.prepareContext(options),
    clipboard: () => hostWindow.navigator.clipboard,
  });
  const noteDrafts = new WorkoutNoteDrafts();
  const measurementNames: Record<Measurement, string> = {
    weight: 'Weight', reps: 'Reps', time: 'Time (seconds or mm:ss)', distance: 'Distance', elevationGain: 'Elevation gain',
  };
  const exerciseTagGroups: Record<TagGroup, string> = { region: 'Body region', role: 'Training role', muscles: 'Muscle group',
    activity: 'Activity type', movement: 'Movement pattern', custom: 'Ungrouped' };
  const fullDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
  const shortDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const monthTitle = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  let days = new WorkoutDays([]);
  let workoutRevision = 0;
  const asDate = (value: string) => new Date(`${value}T00:00:00Z`);
  const normalized = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const tagKey = ({ group, name }: ExerciseTag) => `${group}/${normalized(name)}`;

  function el<Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag, options: Attributes = {}, ...children: Array<Node | string | undefined>
  ): HTMLElementTagNameMap[Tag] {
    const element = createElement(tag);
    for (const [name, value] of Object.entries(options)) {
      if (value !== undefined) element.setAttribute(name, String(value));
    }
    element.append(...children.filter((child) => child !== undefined));
    return element;
  }

  function button(
    label: Node | string, action: Action, options: { className?: string; label?: string; title?: string; disabled?: boolean } = {},
  ): HTMLButtonElement {
    const control = el('button', { type: 'button', class: options.className, 'aria-label': options.label, title: options.title }, label);
    control.disabled = Boolean(options.disabled);
    control.addEventListener('click', () => { if (!state.saving) void action(); });
    return control;
  }

  const overflowId = `rj-navigation-${adapter.makeSetId()}`;
  const calendar = button(lucideIcon(document, 'calendar'), () => navigate(openCalendar), { className: 'nav-icon', label: 'Calendar', title: 'Calendar' });
  const exercises = button(lucideIcon(document, 'dumbbell'), () => navigate(() => view('exercises')),
    { className: 'nav-icon', label: 'Exercises', title: 'Exercises' });
  const overflowToggle = el('button', {
    type: 'button', class: 'nav-icon', 'aria-label': 'Menu', title: 'Menu',
    'aria-expanded': 'false', 'aria-controls': overflowId, popovertarget: overflowId,
  }, lucideIcon(document, 'menu'));
  const menuActions: Array<[Screen[], string, Action]> = [
    [['plans', 'plan'], 'Plans', openPlans],
    [['weekly'], 'Weekly summary', () => openWeekly()],
    [['progress'], 'Progress', () => openProgress(progress.exerciseId, null)],
    [['export'], 'Export', () => view('export')],
  ];
  if (adapter.fileHistory) menuActions.push([[], 'File history', openFileHistory]);
  if (adapter.saveMeasurementSystem) menuActions.push([['settings'], 'Settings', () => view('settings')]);
  const menuItems = menuActions.map(([screens, label, action]) => ({
    screens, control: button(label, () => navigate(action)),
  }));
  const overflow = el('div', { id: overflowId, class: 'nav-overflow', popover: 'auto' }, ...menuItems.map(({ control }) => control));
  const navigation = el('nav', { 'aria-label': 'Rep Journal', hidden: '' }, calendar, exercises, overflowToggle, overflow);
  const disposeSyncIndicator = adapter.mountSyncIndicator?.(navigation);
  const home = button('Rep Journal', () => { if (state.journal) navigate(goToday); },
    { className: 'wordmark', label: 'Rep Journal, Today', title: 'Today' });
  const header = el('div', { class: 'masthead-content' }, home, navigation);
  const toast = el('div', { class: 'record-toast', role: 'status' });
  const app = el('main', { class: 'rj-workspace', id: standalone ? 'app' : undefined, 'aria-busy': 'true' },
    el('p', { role: 'status' }, 'Loading workouts…'));
  root.replaceChildren(el('header', { class: 'masthead' }, header, toast), app);

  function navigate(action: Action) {
    overflow.hidePopover?.();
    void action();
    root.scrollIntoView({ block: 'start' });
  }

  function openFileHistory() {
    const request = adapter.fileHistory;
    if (!request) return;
    const dirty = () => preserveForm() || Boolean(app.querySelector('.session-notes button[type=submit]:enabled'));
    const dialog = el('dialog', { class: 'rj-history', 'aria-label': 'File history' });
    const status = el('p', { role: 'status' }, 'Reading local backups…');
    const month = el('select', { 'aria-label': 'Month' });
    const source = el('select', { 'aria-label': 'Archive' });
    const revision = el('select', { 'aria-label': 'Revision' });
    const preview = el('section', { 'aria-label': 'Workout preview' });
    const actions = el('div', { class: 'rj-history-actions' });
    const capture = el('input', { type: 'checkbox' });
    let pending = false;
    const close = button('Close', () => dialog.close());
    const recovery = button('Recover archive', () => run(async () => {
      if (!hostWindow.confirm('Use this archive as live history? The current CSV stays untouched.')) return;
      await request({ action: 'recover', ...selection(), confirmed: true });
      await sources();
    }));
    dialog.append(el('header', {}, el('h2', {}, 'File history'), close),
      el('label', { class: 'rj-history-capture' }, capture, ' Keep the last 30 revisions per month'),
      el('label', {}, 'Month', month), el('label', {}, 'Archive', source), recovery,
      el('label', {}, 'Revision', revision), status, actions, preview);
    root.append(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
    dialog.showModal();

    async function run(task: () => Promise<void>) {
      if (pending) return;
      pending = true;
      dialog.setAttribute('aria-busy', 'true');
      for (const input of [month, source, revision, capture, close, recovery]) input.disabled = true;
      try { await task(); }
      catch (error) { status.textContent = error instanceof Error ? error.message : String(error); }
      finally {
        pending = false;
        dialog.removeAttribute('aria-busy');
        for (const input of [month, source, revision, capture, close, recovery]) input.disabled = false;
      }
    }
    const selection = () => ({ month: month.value, source: source.value, id: Number(revision.value) });
    const show = async () => {
      preview.replaceChildren();
      actions.replaceChildren();
      if (!revision.value) { status.textContent = 'No revisions yet.'; return; }
      const selected = selection();
      actions.append(button('Export CSV', () => run(async () => {
        const { raw } = await request({ action: 'export', ...selected });
        if (!raw) return;
        const href = URL.createObjectURL(new Blob([new Uint8Array(raw)], { type: 'text/csv' }));
        el('a', { href, download: selected.month + '-r' + selected.id + '.csv' }).click();
        hostWindow.setTimeout(() => URL.revokeObjectURL(href), 10000);
      })));
      const { files, ticket, missing, current, warning } = await request({ action: 'preview', ...selected });
      if (!files) { status.textContent = warning ?? 'Preview unavailable.'; return; }
      const sets = files.reduce((sum, f) => sum + f.workout.sets.length, 0);
      status.textContent = (current ? 'Current version · ' : '') + files.length + (files.length === 1 ? ' session' : ' sessions') + ' · ' + sets + (sets === 1 ? ' set' : ' sets') + (dirty() ? ' · Finish editing before restoring.' : '');
      for (const { workout } of files) {
        preview.append(el('h3', {}, workout.date), ...workout.sets.map(set =>
          el('div', { class: 'rj-history-set' }, el('strong', {}, set.exerciseName), el('span', {}, setValues(set).join(' · ')))));
      }
      if (ticket) actions.append(button(missing ? 'Restore missing CSV' : 'Restore revision', () => run(async () => {
        if (dirty() || !hostWindow.confirm('Restore ' + selected.month + '.csv from revision ' + selected.id + '?')) return;
        const result = await request({ action: 'restore', ticket, confirmed: true });
        if (result.restored) await reload(true, false, true);
        await sources();
        status.textContent = result.warning ?? (result.restored ? 'Month restored.' : 'Already current.');
      }), { disabled: dirty() }));
    };
    const versions = async () => {
      revision.replaceChildren();
      actions.replaceChildren();
      preview.replaceChildren();
      const rows = source.value ? (await request({ action: 'list', ...selection() })).rows ?? [] : [];
      for (const row of rows.reverse()) {
        revision.append(el('option', { value: row.id }, '#' + row.id + ' · ' + new Date(row.time).toLocaleString() +
          ' · ' + row.origin + ' · ' + row.size.toLocaleString() + ' B'));
      }
      await show();
    };
    async function sources() {
      source.replaceChildren();
      recovery.hidden = true;
      const options = month.value ? (await request!({ action: 'sources', month: month.value })).sources ?? [] : [];
      for (const item of options) {
        const option = el('option', { value: item.source }, item.source + ' · ' + item.size.toLocaleString() + ' B' + (item.valid ? '' : ' · damaged'));
        option.disabled = !item.valid;
        source.append(option);
      }
      source.value = options.find(item => item.valid)?.source ?? '';
      recovery.hidden = !source.value || (source.value === 'live' && !options.some(item => item.source === 'staged' || item.source === 'previous'));
      await versions();
    }
    month.onchange = () => { void run(sources); };
    source.onchange = () => {
      recovery.hidden = source.value === 'live' && !source.querySelector('option[value="staged"],option[value="previous"]');
      void run(versions);
    };
    revision.onchange = () => { void run(show); };
    capture.onchange = () => { void run(async () => {
      try { await request({ action: 'configure', enabled: capture.checked }); }
      catch (error) { capture.checked = !capture.checked; throw error; }
    }); };
    void run(async () => {
      const { months, enabled, warning } = await request({ action: 'months' });
      capture.checked = !!enabled;
      for (const item of months ?? []) month.append(el('option', { value: item.month },
        item.month + (item.missing ? ' · missing CSV' : item.covered ? ' · backed up' : ' · no archive')));
      await sources();
      if (warning) status.textContent = warning;
    });
  }

  function positionOverflow() {
    const { bottom, left, right } = overflowToggle.getBoundingClientRect();
    const rtl = hostWindow.getComputedStyle(overflowToggle).direction === 'rtl';
    overflow.style.setProperty('--menu-top', `${bottom + 6}px`);
    overflow.style.setProperty('--menu-inset', `${rtl ? left : document.documentElement.clientWidth - right}px`);
    overflow.style.setProperty('--menu-space', `${header.clientWidth}px`);
  }

  overflow.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') positionOverflow();
  });
  overflow.addEventListener('toggle', (event) => {
    overflowToggle.setAttribute('aria-expanded', String(event.newState === 'open'));
  });
  const menuResize = new hostWindow.ResizeObserver(() => {
    if (overflowToggle.getAttribute('aria-expanded') === 'true') positionOverflow();
  });
  menuResize.observe(header);
  if (typeof overflow.hidePopover !== 'function') {
    overflowToggle.disabled = true;
    void adapter.enablePopover().then(() => {
      overflowToggle.disabled = typeof overflow.hidePopover !== 'function';
    }).catch(() => { overflowToggle.title = 'Menu unavailable'; });
  }

  function entryNotes(use: PlanUse) {
    const markdown = plannedExercise(use)?.notes;
    if (!markdown) return;
    if (!adapter.renderPlanMarkdown) return el('p', { class: 'notes' }, markdown);
    const host = el('div', { class: 'notes' });
    disposeEntryNotes = adapter.renderPlanMarkdown(host, markdown, use.path);
    return host;
  }

  function workouts(): Workout[] {
    return journalData().workouts.map(({ workout }) => workout);
  }

  function workoutDate() {
    return state.date ?? journalData().today;
  }

  function activePlans(day = workoutDate()) {
    return planUses?.active(day, journalData().datedPlans) ?? [];
  }

  function refreshPlansForDate(date: string) {
    void planUses.refreshManual(date, journalData().datedPlans, (path) => adapter.readPlan(path)).then((changed) => {
      if (changed && mounted && date === workoutDate() && (state.screen === 'log' || state.screen === 'plans' || state.screen === 'plan')) render();
    });
  }

  function view(screen: Screen) {
    if (state.screen === 'weekly' && screen !== 'weekly') weeklyVersion++;
    if (state.screen !== screen) overflow.hidePopover?.();
    if (state.screen !== screen || screen !== 'plans') navigationVersion++;
    state.screen = screen;
    render();
    void flushVaultNotesRefresh();
  }

  function goToday() {
    goDate(journalData().today);
    if (localDate() !== journalData().today) void reload();
    void refreshSplits();
  }

  function goDate(date: string) {
    const changed = date !== workoutDate();
    state.date = date === journalData().today ? null : date;
    view('log');
    if (changed) refreshPlansForDate(date);
  }

  function disposeScreen() {
    visibleSets.clear();
    disposeWeeklySummary?.();
    disposeWeeklySummary = undefined;
    hostWindow.clearTimeout(restTick);
    disposeExportScreen?.();
    disposeExportScreen = undefined;
    disposeEntryNotes?.();
    disposeEntryNotes = undefined;
    disposeStrengthChart?.();
    disposeStrengthChart = undefined;
    disposeWeeklyVolumeChart?.();
    disposeWeeklyVolumeChart = undefined;
    disposePlanView?.();
    disposePlanView = undefined;
    updateExerciseList = undefined;
    updateEntryAfterLoad = undefined;
    updateCalendarWorkouts = undefined;
  }

  function render() {
    disposeScreen();
    if (!mounted) return;
    app.replaceChildren();
    app.setAttribute('aria-busy', 'false');
    if (!state.journal) return;

    navigation.hidden = loadingHistory;
    const currentMenuItem = menuItems.find(({ screens }) => screens.includes(state.screen));
    const currentControls: Array<[HTMLButtonElement, boolean]> = [
      [home, state.screen === 'log' && !state.date],
      [calendar, state.screen === 'calendar'],
      [exercises, state.screen === 'exercises' || state.screen === 'edit-exercise'],
      ...menuItems.map(({ control }): [HTMLButtonElement, boolean] => [control, control === currentMenuItem?.control]),
    ];
    for (const [control, current] of currentControls) {
      if (current) control.setAttribute('aria-current', 'page');
      else control.removeAttribute('aria-current');
    }
    overflowToggle.toggleAttribute('data-current', Boolean(currentMenuItem));
    if (state.screen === 'log') app.append(renderLog());
    if (state.screen === 'calendar') app.append(renderCalendar());
    if (state.screen === 'plans') app.append(renderPlans());
    if (state.screen === 'plan') renderPlan();
    if (state.screen === 'entry') app.append(renderEntry());
    if (state.screen === 'edit-set') app.append(renderSetEditor());
    if (state.screen === 'settings') app.append(renderSettings());
    if (state.screen === 'exercises') app.append(renderExercises());
    if (state.screen === 'edit-exercise') app.append(renderExerciseEditor());
    if (state.screen === 'weekly') renderWeekly();
    if (state.screen === 'progress') {
      const page = renderProgress();
      app.append(page);
      const chart = page.querySelector<HTMLElement>('.strength-chart');
      if (chart && drawStrengthChart && progress.report) {
        const { trend, unit } = progress.report;
        disposeStrengthChart = mountStrengthChart(chart, trend, unit, journalData().today, drawStrengthChart, createElement, progress.workout?.id);
      }
      const weeklyChart = page.querySelector<HTMLElement>('.weekly-volume-chart');
      if (weeklyChart && drawWeeklyVolumeChart && progress.report?.selected) {
        const { weeklyVolume, unit, selected } = progress.report;
        disposeWeeklyVolumeChart = mountWeeklyVolumeChart(weeklyChart, weeklyVolume, unit, drawWeeklyVolumeChart, createElement,
          weeklyVolumeMetrics.get(selected.id), (metric) => { weeklyVolumeMetrics.set(selected.id, metric); },
          selectedVolumeWeeks.get(selected.id), (date) => { selectedVolumeWeeks.set(selected.id, date); });
      }
    }
    if (state.screen === 'export') {
      const back = button('Back to workout', () => view('log'), { className: 'text-button' });
      disposeExportScreen = exportScreen.mount(app, journalData().today, back);
    }
    refreshRestTimer();
  }

  function refreshRestTimer() {
    hostWindow.clearTimeout(restTick);
    restTimer.hidden = true;
    if (!mounted || document.hidden || !state.journal || !journalData().restTimerEnabled || !app.contains(restTimer)) return;
    const today = journalData().today;
    if (today !== localDate() || (state.screen === 'entry' ? state.entry?.date : workoutDate()) !== today) return;
    let latest = -Infinity;
    for (const workout of days.on(today)) {
      for (const set of workout.sets) {
        if (set.loggedAt) latest = Math.max(latest, Date.parse(set.loggedAt));
      }
    }
    if (!Number.isFinite(latest)) return;
    restTimer.hidden = false;
    function tick() {
      const now = new Date();
      if (localDate(now) !== today) {
        restTimer.hidden = true;
        return;
      }
      const elapsed = Math.max(0, now.getTime() - latest);
      const seconds = Math.floor(elapsed / 1000);
      restTimer.textContent = `Last set logged ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} ago`;
      restTick = hostWindow.setTimeout(tick, 1000 - elapsed % 1000);
    }
    tick();
  }

  function setRestTimerEnabled(enabled: boolean) {
    if (!state.journal) return;
    state.journal.restTimerEnabled = enabled;
    refreshRestTimer();
  }

  async function openWeekly(week?: string, focusWeek = false) {
    const version = ++weeklyVersion;
    weekly = { week, loading: true, report: state.screen === 'weekly' ? weekly.report : undefined };
    view('weekly');
    if (focusWeek) app.querySelector('select')?.focus();
    try {
      const report = await adapter.readWeeklyCardio(week);
      if (!mounted || version !== weeklyVersion) return;
      weekly = { week, report };
    } catch (error) {
      if (!mounted || version !== weeklyVersion) return;
      weekly = { week, error: message(error) };
    }
    render();
    if (focusWeek) app.querySelector('select')?.focus();
  }

  function renderWeekly() {
    const page = el('section', { class: 'page weekly-cardio-page' },
      button('← Today', goToday, { className: 'text-button' }), el('h1', {}, 'Weekly summary'));
    app.append(page);
    if (weekly.error) {
      page.append(el('p', { role: 'alert', class: 'warning' }, weekly.error),
        button('Try again', () => openWeekly(weekly.week)));
    } else if (weekly.loading) {
      // Keep the week picker available during selection changes.
      if (weekly.report && weekly.week) disposeWeeklySummary = weeklySummary.mount(page, weekly.report, (week) => {
        void openWeekly(week, true);
      }, undefined, weekly.week);
      else page.append(el('p', { role: 'status' }, 'Loading weekly summary…'));
    } else if (weekly.report) {
      disposeWeeklySummary = weeklySummary.mount(page, weekly.report, (week) => { void openWeekly(week, true); }, drawWeeklyCardio);
    }
  }

  function renderSettings() {
    const select = el('select', { name: 'measurementSystem' },
      el('option', { value: 'imperial' }, 'Imperial (lb, mi, ft)'),
      el('option', { value: 'metric' }, 'Metric (kg, km, m)'));
    select.value = journalData().measurementSystem;
    const error = el('p', { class: 'warning', role: 'alert', hidden: '' });
    select.addEventListener('change', () => {
      const system = select.value;
      if (!isMeasurementSystem(system) || !adapter.saveMeasurementSystem) return;
      select.disabled = true;
      error.hidden = true;
      void adapter.saveMeasurementSystem(system).then(() => {
        setMeasurementSystem(system);
      }).catch((reason: unknown) => {
        error.textContent = message(reason);
        error.hidden = false;
        select.value = journalData().measurementSystem;
      }).finally(() => { select.disabled = false; });
    });
    const rest = el('input', { type: 'checkbox', name: 'restTimerEnabled' });
    rest.checked = journalData().restTimerEnabled;
    rest.addEventListener('change', () => {
      if (!adapter.saveRestTimerEnabled) return;
      const enabled = rest.checked;
      rest.disabled = true;
      error.hidden = true;
      void adapter.saveRestTimerEnabled(enabled).then(() => setRestTimerEnabled(enabled)).catch((reason: unknown) => {
        rest.checked = journalData().restTimerEnabled;
        error.textContent = message(reason);
        error.hidden = false;
      }).finally(() => { rest.disabled = false; });
    });
    return el('section', { class: 'page' },
      button('← Workout log', () => view('log'), { className: 'text-button' }),
      el('h1', {}, 'Settings'), el('div', { class: 'entry-form' }, el('label', {}, 'Measurement system', select),
        adapter.saveRestTimerEnabled ? el('label', { class: 'check-field' }, rest, 'Rest timer') : undefined, error));
  }

  function renderLog() {
    const { today, issues } = journalData();
    const day = workoutDate();
    const isToday = day === today;
    const dayWorkouts = days.on(day);
    const previous = days.previous(day);
    const next = days.next(day);
    const header = el('div', { class: 'session-header' },
      button('←', () => { if (previous) goDate(previous); }, { className: 'arrow', label: 'Previous workout day', disabled: !previous }),
      el('div', { class: 'session-title', 'aria-live': 'polite' },
        el('h1', {}, isToday ? 'Today' : shortDate.format(asDate(day))),
        el('p', { class: 'secondary' }, fullDate.format(asDate(day)))),
      button('→', () => goDate(next ?? today), { className: 'arrow', label: 'Next workout day', disabled: !next && day >= today }));
    const panel = el('section', { class: 'log-screen' }, header);
    const actions = el('div', { class: 'log-actions' });
    if (isToday) actions.append(restTimer);
    actions.append(button('+ Log set', () => openEntry(), { className: 'primary' }));
    if (!loadingHistory) actions.append(button('Follow a plan', openPlans));
    panel.append(actions);
    if (isToday && !loadingHistory) {
      const card = splitCard();
      if (card) panel.append(card);
    }
    const plans = activePlans(day);
    if (plans.length > 1) panel.append(el('div', { class: 'plan-banners' }, ...plans.map(renderBanner)));
    if (issues.length) {
      const details = el('details', { class: 'warning' }, el('summary', {}, `${issues.length} vault ${issues.length === 1 ? 'issue' : 'issues'}`));
      details.append(el('ul', {}, ...issues.map((issue) => el('li', {}, issue))));
      panel.append(details);
    }

    const exercises = new Map(journalData().exercises.map((exercise) => [exercise.id, exercise]));
    const grouped = new Map<string, DaySet[]>();
    for (const row of setsOnDay(dayWorkouts)) {
      const group = grouped.get(row.set.exerciseId);
      if (group) group.push(row);
      else grouped.set(row.set.exerciseId, [row]);
    }
    const log = el('div', { class: 'log-groups', 'aria-live': 'polite' });
    if (!grouped.size) log.append(el('p', { class: 'empty' }, 'No sets logged for this day.'));
    for (const [id, sets] of grouped) {
      const exercise = exercises.get(id);
      const name = exercise?.name ?? sets[0].set.exerciseName;
      const progressLabel = `View progress for ${name}`;
      const logLabel = `Log another set for ${name}`;
      const logUnavailable = !exercise ? 'The exercise note is missing.' : exercise.archived ? 'The exercise is archived.' : undefined;
      const controls = el('div', { class: 'exercise-card-actions' },
        loadingHistory ? undefined : button(lucideIcon(document, 'chart-line'), () => openProgress(id, sets[sets.length - 1].workout), {
          className: 'exercise-card-action', label: progressLabel, title: progressLabel,
        }),
        button(lucideIcon(document, 'plus'), () => openEntry(id), {
          className: 'exercise-card-action', label: logLabel, title: logUnavailable ?? logLabel, disabled: Boolean(logUnavailable),
        }));
      const rows = sets.map(({ workout, set }, index) => el('li', { class: 'set-row' },
        logMeasurements({ workout, set }, ...setValues(set, exercise).map((value) => el('span', {}, value))),
        loadingHistory ? undefined : button('Edit set', () => {
          state.setEditor = { session: workout, set, name, setNumber: index + 1 };
          view('edit-set');
        }, { className: 'text-button', label: `Edit set ${index + 1} for ${name}` })));
      log.append(el('section', { class: 'exercise-card' },
        el('header', { class: 'exercise-card-header' }, el('h2', {}, name), controls), el('ol', {}, ...rows)));
    }
    panel.append(log);
    if (historyError) panel.append(el('p', { role: 'alert', class: 'warning' }, historyError),
      button('Retry loading history', () => reload(true)));
    else if (loadingHistory) panel.append(el('p', { role: 'status', class: 'secondary' }, 'Loading workout history…'));
    else {
      const withNotes = dayWorkouts.filter((workout) => workout.notes || noteDrafts.get(day, workout.id));
      if (withNotes.length) {
        withNotes.forEach((workout, index) => panel.append(renderWorkoutNotes(workout, day,
          withNotes.length > 1 ? `Workout note ${index + 1}` : 'Workout notes')));
      }
      if (noteDrafts.get(day, null)) panel.append(renderWorkoutNotes(undefined, day, 'Unsaved workout note'));
      else if (!withNotes.length) panel.append(renderWorkoutNotes(dayWorkouts[0], day));
    }
    if (plans.length === 1) panel.append(renderBanner(plans[0]));
    if (isToday && !loadingHistory && !historyError) panel.append(weeklySummary.snapshot(currentWeekReport(journalData(), today, date => days.on(date)),
      button('Weekly summary', () => navigate(() => openWeekly()), { className: 'text-button' })));
    return panel;
  }

  function setValues(set: WorkoutSet, exercise?: ExerciseNote) {
    const values = [];
    const units = displayUnits(journalData().measurementSystem, exercise);
    if (set.load && set.load.mode !== 'bodyweight') {
      const suffix = set.load.mode === 'assistance' ? ' assistance' : '';
      values.push(`${set.load.mode === 'added' ? '+' : ''}${describeWeight(set.load, units.weightUnit)}${suffix}`);
    }
    if (set.reps !== undefined) values.push(`${set.reps} ${set.reps === 1 ? 'rep' : 'reps'}`);
    if (set.durationSeconds !== undefined) {
      const minutes = Math.floor(set.durationSeconds / 60);
      values.push(minutes ? `${minutes}:${String(set.durationSeconds % 60).padStart(2, '0')} min` : `${set.durationSeconds} sec`);
    }
    if (set.distance) values.push(describeDistance(set.distance, units.distanceUnit));
    if (set.elevationGain) values.push(describeElevationGain(set.elevationGain, units.elevationUnit));
    return values;
  }

  function recordBadge(reps: number | undefined) {
    if (reps === undefined) return;
    const label = `${reps}-rep PR`;
    return el('span', { class: 'record-badge', role: 'img', 'aria-label': label, title: label },
      lucideIcon(document, 'trophy'), label);
  }

  function logMeasurements(row: DaySet, ...values: Node[]) {
    const host = el('span', { class: 'set-measurements' }, ...values);
    visibleSets.set(host, row);
    updateRecordBadge(host, row);
    return host;
  }

  function updateRecordBadge(host: HTMLElement, { workout, set }: DaySet) {
    const earned = personalRecordSetIds[workout.id]?.includes(set.id);
    const badge = host.querySelector('.record-badge');
    if (!earned) badge?.remove();
    else if (!badge) {
      const earnedBadge = recordBadge(set.reps);
      if (earnedBadge) host.append(earnedBadge);
    }
  }

  function celebrateRecord(set: WorkoutSet) {
    const exercise = journalData().exercises.find(({ id }) => id === set.exerciseId);
    const [weight] = setValues(set, exercise);
    toast.textContent = `New ${set.reps}-rep PR! · ${exercise?.name ?? set.exerciseName} · ${weight}`;
    hostWindow.clearTimeout(toastTimer);
    toastTimer = hostWindow.setTimeout(() => { toast.textContent = ''; }, 5000);
  }

  function recordWorkout({ path, workout, personalRecordSetIds: records, historyWarning }: WorkoutSaveResult) {
    if (historyWarning) {
      hostWindow.clearTimeout(toastTimer);
      toast.textContent = historyWarning;
      toastTimer = hostWindow.setTimeout(() => { toast.textContent = ''; }, 12000);
    }
    const previous = days.update({ path, workout });
    progressIndex?.update(workout, previous?.id);
    journalData().workouts = days.files;
    workoutRevision++;
    personalRecordSetIds = records ?? exactRepRecordIds(workouts());
    refreshRestTimer();
  }

  async function saveChange<T>(
    submit: HTMLButtonElement, error: HTMLElement, apply: () => Promise<T>, saved: (value: T) => void,
  ): Promise<void> {
    const form = submit.closest('form');
    if (!form || state.saving) return;
    state.saving = true;
    type FormControl = HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLFieldSetElement;
    const controls = [...form.querySelectorAll<FormControl>('button, input, select, textarea, fieldset')].filter(control => !control.disabled);
    const label = [...submit.childNodes];
    for (const control of controls) control.disabled = true;
    submit.textContent = 'Saving…';
    error.hidden = true;
    let committed = false;
    try {
      const result = await apply();
      if (mounted) {
        // An older background read must not replace this committed edit.
        if (!loadingHistory) refreshVersion++;
        saved(result);
        committed = true;
      }
    } catch (failure) {
      error.textContent = message(failure);
      error.hidden = false;
      if (mounted) error.scrollIntoView({ block: 'nearest' });
    } finally {
      state.saving = false;
      submit.replaceChildren(...label);
      for (const control of controls) control.disabled = false;
      if (showTodayPending) {
        showTodayPending = false;
        if (committed && mounted && state.screen === 'entry') goToday();
      }
      void flushVaultNotesRefresh();
    }
  }

  function renderWorkoutNotes(session: Workout | undefined, date: string, label = 'Workout notes') {
    const workoutId = session?.id ?? null;
    const draft = noteDrafts.get(date, workoutId);
    const original = draft?.original ?? session?.notes ?? '';
    const originalValue = original.replace(/\r\n?/g, '\n');
    const field = el('textarea', { name: 'notes', rows: 3 });
    field.value = draft?.value ?? original;
    const details = el('details', { class: 'session-notes', open: session?.notes || draft ? '' : undefined }, el('summary', {}, label));
    const submit = el('button', { type: 'submit', class: 'primary' }, 'Save notes');
    const error = el('p', { role: 'alert', class: 'warning', hidden: '' });
    const restore = button('Use saved notes', () => {
      const index = [...app.querySelectorAll('details.session-notes')].indexOf(details);
      noteDrafts.clear(date, workoutId);
      render();
      app.querySelectorAll<HTMLTextAreaElement>('.session-notes textarea')[index]?.focus();
    });
    restore.hidden = !draft || original === (session?.notes ?? '');
    const form = el('form', { class: 'entry-form' }, el('label', {}, 'Notes', field), error, el('div', { class: 'plan-controls' }, submit, restore));
    form.addEventListener('focusout', () => {
      hostWindow.queueMicrotask(() => { void flushVaultNotesRefresh(); });
    });
    const update = () => {
      submit.disabled = field.value === originalValue || (!session && !field.value.trim());
    };
    update();
    field.addEventListener('input', () => {
      if (field.value === originalValue) noteDrafts.clear(date, workoutId);
      else noteDrafts.save(date, workoutId, { original, value: field.value,
        newWorkoutId: session ? undefined : noteDrafts.get(date, workoutId)?.newWorkoutId ?? adapter.makeSetId() });
      update();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      const change = { kind: 'notes', original, value: field.value } as const;
      const input: WorkoutEditInput = workoutId === null
        ? { date, selectedDate: Boolean(state.date), workoutId, newWorkoutId: noteDrafts.get(date, null)?.newWorkoutId ?? adapter.makeSetId(), change }
        : { date, workoutId, change };
      void saveChange(submit, error, () => adapter.editWorkout(input), (saved) => {
        noteDrafts.clear(date, workoutId);
        recordWorkout(saved);
        goDate(saved.workout.date);
      });
    });
    details.append(form);
    return details;
  }

  function setFields(
    measurements: readonly Measurement[], values: SetInputs,
    units: Pick<ExerciseNote, 'distanceUnit' | 'elevationUnit'> & { weight?: { mode: LoadMode; unit: WeightUnit } },
    addWeightIncrement = false,
  ) {
    const { weight, distanceUnit = 'm', elevationUnit = 'm' } = units;
    const fields = el('div', { class: 'entry-fields' });
    for (const measurement of measurements) {
      const optional = measurement === 'elevationGain';
      const decimal = measurement === 'weight' || measurement === 'distance' || optional;
      const input = measurement === 'time'
        ? el('input', { name: measurement, type: 'text', required: '' })
        : el('input', { name: measurement, type: 'number', inputmode: decimal ? 'decimal' : 'numeric',
          required: optional ? undefined : '', min: decimal ? 0 : 1, step: decimal ? 'any' : 1,
          max: measurement === 'weight' ? 100000 : measurement === 'reps' ? 1000 : undefined });
      if (values[measurement] !== undefined) input.value = String(values[measurement]);
      const name = weight?.mode === 'assistance' ? 'Assistance' : weight?.mode === 'added' ? 'Added weight' : 'Weight';
      const label = measurement === 'distance' ? `Distance (${distanceUnit})`
        : measurement === 'elevationGain' ? `Elevation gain (${elevationUnit})`
        : measurement === 'weight' ? `${name} (${weight?.unit ?? journalData().unit})` : measurementNames[measurement];
      const field = el('label', {}, label, input);
      if (measurement === 'weight' && weight && addWeightIncrement) {
        const increment = weight.unit === 'kg' ? 22.5 : 45;
        const actionLabel = `Add ${increment} ${weight.unit}`;
        const addWeight = button(`+${increment}`, () => {
          if (input.validity.badInput || input.validity.rangeUnderflow || input.validity.rangeOverflow) {
            input.reportValidity();
            return;
          }
          const current = input.value || '0';
          if (Number(current) > Number(input.max) - increment) return;
          const { min, step } = input;
          // Use the draft as the step base so native decimal stepping adds the increment without snapping.
          input.min = current;
          input.step = String(increment);
          try {
            input.stepUp();
          } finally {
            input.min = min;
            input.step = step;
          }
        }, { className: 'weight-increment', label: actionLabel, title: actionLabel });
        fields.append(el('div', { class: 'entry-weight-field' }, field, addWeight));
      } else {
        fields.append(field);
      }
    }
    if (measurements.includes('time') || measurements.includes('distance') || values.cardio) {
      const cardio = values.cardio;
      const details = el('details', {}, el('summary', {}, 'Heart rate & intensity (optional)'));
      function addCardioField(name: string, label: string, value?: number | null) {
        const input = el('input', { name, type: 'number', min: 0, step: 'any', inputmode: 'decimal' });
        input.addEventListener('invalid', () => { details.open = true; });
        if (value != null) input.value = String(value);
        details.append(el('label', {}, label, input));
      }
      for (let i = 0; i < 5; i++) addCardioField('zone' + i, `Zone ${i + 1} (seconds)`, cardio?.zoneSeconds?.[i]);
      addCardioField('moderateMinutes', 'Moderate minutes', cardio?.moderateMinutes);
      addCardioField('vigorousMinutes', 'Vigorous minutes', cardio?.vigorousMinutes);
      fields.append(details);
    }
    return fields;
  }

  function readSetFields(form: HTMLFormElement, measurements: readonly Measurement[], editing = false): SetInputs {
    const values: SetInputs = {};
    for (const kind of measurements) {
      const input = inputFor(form, kind);
      if (kind === 'time') values.time = input.value;
      else if (kind === 'elevationGain' && !input.value && !input.validity.badInput) {
        if (editing) values.elevationGain = null;
      } else values[kind] = input.valueAsNumber;
    }
    if (form.elements.namedItem('zone0')) {
      const cardio: NonNullable<WorkoutSet['cardio']> = {};
      const zoneSeconds: NonNullable<typeof cardio.zoneSeconds> = [null, null, null, null, null];
      for (let i = 0; i < zoneSeconds.length; i++) {
        const field = inputFor(form, 'zone' + i);
        if (field.value) zoneSeconds[i] = field.valueAsNumber;
      }
      if (zoneSeconds.some(seconds => seconds !== null)) cardio.zoneSeconds = zoneSeconds;
      for (const key of ['moderateMinutes', 'vigorousMinutes'] as const) {
        const field = inputFor(form, key);
        if (field.value) cardio[key] = field.valueAsNumber;
      }
      if (Object.keys(cardio).length) values.cardio = cardio;
      else if (editing) values.cardio = null;
    }
    return values;
  }

  function renderSetEditor() {
    const { session, set, name, setNumber } = required(state.setEditor);
    const weight = set.load?.mode && set.load.mode !== 'bodyweight' ? set.load : undefined;
    const exercise = journalData().exercises.find(({ id }) => id === set.exerciseId);
    const values = { weight: weight?.value, reps: set.reps, time: set.durationSeconds, distance: set.distance?.value,
      elevationGain: set.elevationGain?.value, cardio: set.cardio };
    const measurementKeys = setMeasurements(set);
    if (!set.elevationGain && exercise?.measurements.includes('elevationGain')) measurementKeys.push('elevationGain');
    const elevationUnit = set.elevationGain?.unit ?? entryUnits(journalData().unit, journalData().measurementSystem, exercise).elevationUnit;
    const fields = setFields(measurementKeys, values, {
      weight, distanceUnit: set.distance?.unit, elevationUnit,
    });
    const error = el('p', { role: 'alert', class: 'warning', hidden: '' });
    const submit = el('button', { type: 'submit', class: 'primary' }, 'Save set');
    const confirm = el('fieldset', { class: 'delete-confirm', hidden: '' }, el('legend', {}, 'Delete this set?'));
    const deleteButton = button('Delete set', () => {
      confirm.hidden = false;
      deleteButton.hidden = true;
      confirm.querySelector('button')?.focus();
    }, { className: 'text-button warning' });
    const cancel = button('Cancel', () => {
      confirm.hidden = true;
      deleteButton.hidden = false;
      deleteButton.focus();
    });
    const remove = button('Confirm delete', () => {
      void submitChange(remove, { kind: 'remove', original: set });
    }, { className: 'warning' });
    confirm.append(el('div', { class: 'plan-controls' }, cancel, remove));
    const form = el('form', { class: 'entry-form' }, fields, el('div', { class: 'plan-controls' }, submit, deleteButton), confirm, error);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const changed = readSetFields(form, measurementKeys, true);
      void submitChange(submit, { kind: 'edit', original: set, values: changed, elevationUnit });
    });
    function submitChange(control: HTMLButtonElement, change: ExistingWorkoutChange) {
      return saveChange(control, error, () => adapter.editWorkout({ date: session.date, workoutId: session.id, change }), (saved) => {
        recordWorkout(saved);
        goDate(saved.workout.date);
      });
    }
    return el('section', { class: 'page' }, button('← Workout log', () => view('log'), { className: 'text-button' }),
      el('h1', {}, 'Edit set'),
      el('div', {},
        el('p', {}, `${name} · Set ${setNumber}`),
        el('p', { class: 'secondary' },
          el('time', { datetime: session.date }, session.date))),
      form);
  }

  function recordExercise(exercise: ExerciseNote) {
    if (loadingHistory) exercisesSavedDuringLoad.set(exercise.id, exercise);
    journalData().exercises = [...journalData().exercises.filter(({ id }) => id !== exercise.id), exercise]
      .sort((a, b) => a.name.localeCompare(b.name));
    progressIndex?.replaceExercises(journalData().exercises);
    const names = [exercise.name, ...exercise.aliases].map(normalized);
    journalData().starters = journalData().starters.filter((starter) => starter.id !== exercise.id &&
      ![starter.name, ...starter.aliases].some((name) => names.includes(normalized(name))));
  }

  function openExerciseEditor(exercise: ExerciseNote | null = null, from: EditorOrigin = 'exercises', initialName = '') {
    state.exerciseEditor = { exercise, id: exercise?.id ?? adapter.makeSetId(), unit: journalData().unit, from, initialName };
    view('edit-exercise');
  }

  function renderExercises() {
    const search = el('input', { type: 'search', 'aria-label': 'Search exercises', placeholder: 'Search names and aliases' });
    const list = el('div', { class: 'plan-list', 'aria-live': 'polite' });
    search.value = state.exerciseSearch ?? '';
    function renderList() {
      const focused = list.querySelector<HTMLButtonElement>('button:focus')?.dataset.exerciseId;
      let nextFocus: HTMLButtonElement | undefined;
      const term = search.value.trim().toLocaleLowerCase();
      const visible = journalData().exercises.filter(({ name, aliases }) => [name, ...aliases].some((value) => value.toLocaleLowerCase().includes(term)));
      visible.sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name));
      list.replaceChildren();
      for (const exercise of visible) {
        const choice = button(exercise.name, () => openExerciseEditor(exercise), { className: 'plan-option' });
        choice.dataset.exerciseId = exercise.id;
        if (exercise.id === focused) nextFocus = choice;
        const subtitle = [exercise.archived ? 'Archived' : '', ...exercise.aliases].filter(Boolean).join(' · ');
        if (subtitle) choice.append(el('span', { class: 'secondary' }, subtitle));
        list.append(choice);
      }
      if (!visible.length) list.append(el('p', { class: 'empty' }, 'No matching exercises.'));
      if (focused) (nextFocus ?? search).focus({ preventScroll: true });
    }
    search.addEventListener('input', () => {
      state.exerciseSearch = search.value;
      renderList();
    });
    renderList();
    updateExerciseList = renderList;
    return el('section', { class: 'page' }, button('← Workout log', () => view('log'), { className: 'text-button' }),
      el('div', { class: 'manage-heading' }, el('h1', {}, 'Exercises'),
        button('New exercise', () => openExerciseEditor(), { className: 'primary' })),
      search, list);
  }

  function renderExerciseEditor() {
    const { exercise, id, unit, from, initialName } = required(state.exerciseEditor);
    function exitEditor(saved?: ExerciseNote) {
      if (from === 'progress') void openProgress(saved?.id ?? id);
      else if (from === 'entry' && saved) selectEntryExercise(saved.id);
      else view(from);
    }
    const name = el('input', { name: 'name', required: 'required', maxlength: 120 });
    name.value = exercise?.name ?? initialName;
    const aliases = el('textarea', { name: 'aliases', rows: 2 });
    aliases.value = exercise?.aliases.join('\n') ?? '';
    const tracked = new Set<Measurement>(exercise?.measurements ?? ['weight', 'reps']);
    const measurements = el('fieldset', { class: 'exercise-checks' }, el('legend', {}, 'Measurements'));
    const chooseUnit = (name: string, values: readonly string[], current?: string) => {
      const select = el('select', { name }, el('option', { value: '' }, 'Use journal default'),
        ...values.map((unit) => el('option', { value: unit }, unit)));
      select.value = current ?? '';
      return select;
    };
    const weightUnits = ['lb', 'kg'] as const;
    const weight = chooseUnit('weightUnit', weightUnits, exercise?.weightUnit);
    const distance = chooseUnit('distanceUnit', distanceUnits, exercise?.distanceUnit);
    const elevation = chooseUnit('elevationUnit', elevationUnits, exercise?.elevationUnit);
    const weightField = el('label', { hidden: tracked.has('weight') ? undefined : '' }, 'Weight unit', weight);
    const distanceField = el('label', { hidden: tracked.has('distance') ? undefined : '' }, 'Distance unit', distance);
    const elevationField = el('label', { hidden: tracked.has('elevationGain') ? undefined : '' }, 'Elevation unit', elevation);
    for (const [key, label] of Object.entries({ ...measurementNames, time: 'Time' }) as Array<[Measurement, string]>) {
      const input = el('input', { type: 'checkbox', name: 'measurements', value: key });
      input.checked = tracked.has(key);
      input.addEventListener('change', () => {
        if (input.checked) tracked.add(key);
        else tracked.delete(key);
        weightField.hidden = !tracked.has('weight');
        distanceField.hidden = !tracked.has('distance');
        elevationField.hidden = !tracked.has('elevationGain');
      });
      measurements.append(el('label', { class: 'check-field' }, input, label));
    }
    const tags = el('details', { class: 'exercise-tags' }, el('summary', {}, 'Exercise tags'));
    const tagsFields: Array<[TagGroup, HTMLTextAreaElement]> = [];
    for (const [group, label] of Object.entries(exerciseTagGroups) as Array<[TagGroup, string]>) {
      const field = el('textarea', { name: group, rows: 2 });
      field.value = exercise?.tags.filter((tag) => tag.group === group).map((tag) => tag.name).join('\n') ?? '';
      tagsFields.push([group, field]);
      tags.append(el('label', {}, label, field));
    }
    const archived = el('input', { type: 'checkbox', name: 'archived' });
    archived.checked = exercise?.archived ?? false;
    const submit = el('button', { type: 'submit', class: 'primary' }, 'Save exercise');
    const error = el('p', { role: 'alert', class: 'warning', hidden: '' });
    const form = el('form', { class: 'entry-form' }, el('label', {}, 'Display name', name),
      el('label', {}, 'Search aliases, one per line', aliases), measurements, weightField, distanceField, elevationField, tags,
      el('label', { class: 'check-field' }, archived, 'Archived'), error, el('div', {}, submit));
    const split = (value: string) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const values = {
        name: name.value.trim(), aliases: split(aliases.value), archived: archived.checked, measurements: [...tracked],
        weightUnit: tracked.has('weight') ? weightUnits.find(unit => unit === weight.value) ?? null : undefined,
        distanceUnit: tracked.has('distance') ? distanceUnits.find(unit => unit === distance.value) ?? null : undefined,
        elevationUnit: tracked.has('elevationGain') ? elevationUnits.find(unit => unit === elevation.value) ?? null : undefined,
        tags: tagsFields.flatMap(([group, field]) => split(field.value).map((name) => ({ group, name }))),
      };
      void saveChange(submit, error, () => adapter.saveExercise({ exerciseId: id, original: exercise, values }, unit), (saved) => {
        recordExercise(saved);
        state.exerciseSearch = '';
        exitEditor(saved);
      });
    });
    const back = from === 'progress' ? '← Progress' : from === 'entry' ? '← Log a set' : '← Exercises';
    return el('section', { class: 'page' }, button(back, () => exitEditor(), { className: 'text-button' }),
      el('h1', {}, exercise ? 'Edit exercise' : 'New exercise'),
      exercise && adapter.openExerciseNote
        ? button('Open exercise note', () => adapter.openExerciseNote?.(exercise), { className: 'text-button' }) : undefined,
      form);
  }

  function openProgress(exerciseId = progress.exerciseId, workout = progress.workout) {
    progress.exerciseId = exerciseId;
    progress.workout = workout;
    progress.report = null;
    progress.error = '';
    try {
      const data = journalData();
      progressIndex ??= new ProgressIndex(data);
      const report = progressIndex.report(exerciseId, data.unit, data.measurementSystem);
      progress.report = report;
      progress.exerciseId = report.selected?.id ?? null;
    } catch (error) {
      progress.error = message(error);
    }
    view('progress');
  }

  function renderProgress() {
    const workout = progress.workout;
    const back = workout ? button('Back to workout', () => {
      progress.workout = null;
      view('log');
    }, { className: 'text-button' }) : undefined;
    const page = el('section', { class: 'page' }, back, el('h1', {}, 'Progress'));
    if (progress.error) {
      page.append(el('p', { role: 'alert', class: 'warning' }, progress.error), button('Try again', () => openProgress()));
    } else if (!progress.report) {
      page.append(el('p', { role: 'status' }, 'Loading exercise history…'));
    } else if (progress.report.selected) {
      const { selected, sessions, trend, unit } = progress.report;
      const note = journalData().exercises.find(({ id }) => id === selected.id);
      const controls = el('div', { class: 'plan-controls' }, button('Choose exercise', () => openProgress(null)));
      if (note) {
        controls.append(button('Edit exercise', () => openExerciseEditor(note, 'progress')));
        if (adapter.openExerciseNote) controls.append(button('Open exercise note', () => adapter.openExerciseNote?.(note)));
      }
      const label = selected.missingNote ? 'Exercise note missing' : (selected.archived ? 'Archived' : '');
      page.append(controls, el('div', { class: 'progress-heading' }, el('h2', {}, selected.name),
        label ? el('p', { class: 'secondary' }, label) : undefined));
      if (progress.report.weeklyVolume.length && drawWeeklyVolumeChart) {
        page.append(el('section', { class: 'weekly-volume-chart', 'aria-label': 'Weekly volume' },
          el('h3', {}, 'Weekly volume'),
          el('p', { class: 'secondary' }, 'Up to 12 weeks through the latest logged set.')));
      }
      if (trend.length && adapter.drawStrengthChart) {
        page.append(el('section', { class: 'strength-chart', 'aria-label': 'Estimated 1RM chart' },
          el('h3', {}, 'Estimated 1RM')));
      }
      const history = el('section', { class: 'progress-history', 'aria-label': 'Exercise history' }, el('h3', {}, 'Exercise history'));
      if (!sessions.length) history.append(el('p', { class: 'empty' }, 'No sets recorded for this exercise.'));
      const expanded = workout ? Math.max(0, sessions.findIndex(({ id }) => id === workout.id)) : 0;
      function sessionCard(index: number) {
        const { date, number, sets, estimatedMax, recordedSingle, personalRecordReps } = sessions[index];
        const strengthLabel = recordedSingle ? 'Lifted' : 'Estimated 1RM';
        const estimate = estimatedMax === undefined ? undefined : el('span', { class: 'secondary' }, `${strengthLabel} · ${estimatedMax.toFixed(1)} ${unit}`);
        const dateLabel = el('time', { datetime: date }, date);
        const count = `${sets.length} ${sets.length === 1 ? 'set' : 'sets'}`;
        const summary = el('summary', {}, dateLabel, number ? ` · Session ${number}` : '', ` · ${count}`, estimate);
        const card = el('details', { class: 'exercise-card progress-session', open: index === expanded ? '' : undefined }, summary);
        function populate() {
          const rows = sets.map((set, row) => el('li', { class: 'set-row' },
            el('span', { class: 'secondary' }, `${row + 1}`),
            el('span', { class: 'set-measurements' }, set, recordBadge(personalRecordReps?.[row]))));
          card.append(el('ol', {}, ...rows));
        }
        if (card.open) populate();
        else card.addEventListener('toggle', populate, { once: true });
        return card;
      }
      // Start on the requested workout, including deep links into long histories.
      const pageSize = 50;
      let start = Math.floor(expanded / pageSize) * pageSize;
      let end = start;
      const newer = button('Show newer sessions', () => {
        const limit = Math.max(0, start - pageSize);
        while (start > limit) newer.after(sessionCard(--start));
        newer.hidden = !start;
        newer.nextElementSibling?.querySelector('summary')?.focus();
      });
      const older = button('Show older sessions', () => showOlder(true));
      function showOlder(focus: boolean) {
        const first = end;
        const limit = Math.min(sessions.length, end + pageSize);
        while (end < limit) {
          const card = sessionCard(end++);
          older.before(card);
          if (focus && end === first + 1) card.querySelector('summary')?.focus();
        }
        older.hidden = end >= sessions.length;
      }
      history.append(newer, older);
      newer.hidden = !start;
      showOlder(false);
      page.append(history);
    } else {
      page.append(renderExercisePicker(progress.report.exercises, progress, (exercise) => { void openProgress(exercise.id); }, progress.report.tags));
    }
    return page;
  }

  function renderExercisePicker(
    exercises: readonly ExerciseChoice[], picker: Picker, choose: (exercise: ExerciseChoice, control: HTMLButtonElement) => void,
    tags: readonly ExerciseTag[], create?: (name: string) => void, suggestions = new Map<string, Suggestion>(),
  ) {
    const search = el('input', { type: 'search', 'aria-label': 'Search exercises', placeholder: 'Search names and aliases' });
    search.value = picker.search;
    const list = el('div', { class: 'plan-list' });
    const results = el('p', { class: 'secondary', role: 'status' });
    const rank = (exercise: ExerciseChoice) => suggestions.get(exercise.id)?.rank ?? suggestions.size;
    function renderList() {
      const term = normalized(search.value);
      const visible = [];
      for (const exercise of exercises) {
        const keys = new Set(exercise.tags.map(tagKey));
        if ([...picker.tags].some((tag) => !keys.has(tag))) continue;
        const names = [exercise.name, ...exercise.aliases].map(normalized);
        if ([...names, normalized(exercise.equipment)].some((name) => name.includes(term))) {
          visible.push({ exercise, exact: names.includes(term) });
        }
      }
      visible.sort((a, b) => Number(b.exact) - Number(a.exact) || rank(a.exercise) - rank(b.exercise));
      results.textContent = visible.length ? `${visible.length} ${visible.length === 1 ? 'exercise' : 'exercises'}` : 'No matching exercises.';
      list.replaceChildren(...visible.map(({ exercise }) => {
        const suggestion = suggestions.get(exercise.id);
        const choice = button(el('span', {}, exercise.name), () => choose(exercise, choice), { className: 'plan-option' });
        if (suggestion) choice.setAttribute('data-plan-status', suggestion.status);
        const description = [suggestion?.label, exercise.starter ? 'Starter exercise' : '', exercise.archived ? 'Archived' : '',
          exercise.missingNote ? 'Exercise note missing' : '',
          ...exercise.aliases].filter(Boolean).join(' · ');
        if (description) choice.append(el('span', { class: 'secondary' }, description));
        return choice;
      }));
      if (create && (!term || !exercises.some((exercise) => [exercise.name, ...exercise.aliases].some((name) => normalized(name) === term)))) {
        const name = search.value.trim();
        list.append(button(name ? `Create exercise “${name}”` : 'Create an exercise', () => create(name), { className: 'plan-option' }));
      }
    }
    const summary = el('summary', {}, 'Filter by tags');
    const filters = el('details', { class: 'exercise-filters', open: picker.tags.size ? '' : undefined }, summary);
    const update = () => {
      summary.textContent = picker.tags.size ? `Filter by tags (${picker.tags.size})` : 'Filter by tags';
      renderList();
    };
    for (const [group, name] of Object.entries(exerciseTagGroups)) {
      const choices = tags.filter((tag) => tag.group === group);
      if (!choices.length) continue;
      const field = el('fieldset', { class: 'exercise-checks' }, el('legend', {}, name));
      for (const tag of choices) {
        const key = tagKey(tag);
        const checkbox = el('input', { type: 'checkbox' });
        checkbox.checked = picker.tags.has(key);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) picker.tags.add(key);
          else picker.tags.delete(key);
          update();
        });
        field.append(el('label', { class: 'check-field' }, checkbox, tag.name));
      }
      filters.append(field);
    }
    filters.append(button('Clear tag filters', () => {
      picker.tags.clear();
      for (const input of filters.querySelectorAll('input')) input.checked = false;
      update();
    }, { className: 'text-button' }));
    search.addEventListener('input', () => {
      picker.search = search.value;
      renderList();
    });
    update();
    return el('div', { class: 'page' }, search, tags.length ? filters : undefined, results, list);
  }

  function renderBanner(use: PlanUse) {
    const title = use.plan.title ?? use.title;
    const entry = plannedExercise(use);
    const current = use.plan.sections[use.section];
    return el('aside', { class: 'plan-banner', 'aria-label': title, 'data-plan-path': use.path },
      el('div', {}, el('strong', {}, title),
        el('p', { class: 'secondary', 'aria-live': 'polite' }, entry ? `Up next · ${entry.name}` : `Active section · ${current.name}`),
        button('View plan', () => showActivePlan(use), { className: 'text-button' })),
      entry ? button('Start', () => openPlannedEntry(use), {
        className: 'primary', label: `Start ${entry.name}`,
      }) : button('Done', () => finishPlanSection(use), {
        className: 'plan-done', label: `Done with ${current.name}`,
      }));
  }

  function openCalendar() {
    const day = workoutDate();
    state.calendarMonth = asDate(day.slice(0, 7) + '-01');
    view('calendar');
  }

  function moveMonth(delta: number) {
    state.calendarMonth.setUTCMonth(state.calendarMonth.getUTCMonth() + delta);
    render();
  }

  function calendarWorkouts() {
    const date = state.calendarMonth;
    const month = date.toISOString().slice(0, 7);
    const endOfMonth = new Date(date);
    endOfMonth.setUTCMonth(date.getUTCMonth() + 1, 0);
    const daysInMonth = endOfMonth.getUTCDate();
    const selectedDate = workoutDate();
    const grid = el('div', { class: 'calendar-grid', 'aria-label': 'Workout dates' },
      ...['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => el('span', { class: 'weekday' }, day)));
    for (let pad = 0; pad < date.getUTCDay(); pad++) grid.append(el('span', { 'aria-hidden': 'true' }));
    for (let number = 1; number <= daysInMonth; number++) {
      const day = `${month}-${String(number).padStart(2, '0')}`;
      const entries = days.on(day);
      const count = entries.reduce((total, workout) => total + workout.sets.length, 0);
      const label = `${fullDate.format(asDate(day))}, ${count} ${count === 1 ? 'set' : 'sets'}`;
      const control = button(String(number), () => goDate(day), { className: 'calendar-day', label });
      if (day === journalData().today) control.setAttribute('aria-current', 'date');
      control.setAttribute('aria-pressed', String(day === selectedDate));
      if (entries.length) {
        control.setAttribute('data-has-workout', '');
        const markers = el('span', { class: 'markers', 'aria-hidden': 'true' }, el('i'));
        control.append(markers);
      }
      grid.append(control);
    }
    return [grid, el('p', { class: 'legend secondary' }, el('span', { class: 'markers', 'aria-hidden': 'true' }, el('i')), 'Workout logged')];
  }

  function renderCalendar() {
    const date = state.calendarMonth;
    const month = date.toISOString().slice(0, 7);
    const workoutList = el('div', { class: 'calendar-workouts' }, ...calendarWorkouts());
    updateCalendarWorkouts = () => workoutList.replaceChildren(...calendarWorkouts());
    const picker = el('input', { type: 'date', min: '0001-01-01', max: '9999-12-31', required: '' });
    const day = workoutDate();
    picker.value = day.startsWith(month + '-') ? day : month + '-01';
    const jump = el('form', { class: 'calendar-date-picker' }, el('label', {}, 'Workout date', picker),
      el('button', { type: 'submit' }, 'Go to date'));
    jump.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!state.saving) goDate(picker.value);
    });
    return el('section', { class: 'page' }, button('← Workout log', () => view('log'), { className: 'text-button' }),
      el('h1', {}, 'Workout calendar'),
      el('div', { class: 'session-header calendar-header' },
        button('←', () => moveMonth(-1), { className: 'arrow', label: 'Previous month', disabled: month === '0001-01' }),
        el('strong', { 'aria-live': 'polite' }, monthTitle.format(date)),
        button('→', () => moveMonth(1), { className: 'arrow', label: 'Next month', disabled: month === '9999-12' })),
      workoutList, jump);
  }

  async function openPlans() {
    const version = ++planPickerVersion;
    state.plans = undefined;
    state.planError = '';
    view('plans');
    void refreshSplits();
    let plans: PlanNote[] | undefined;
    let problem = '';
    try { plans = await adapter.listPlans(); }
    catch (error) { problem = message(error); }
    if (!mounted || version !== planPickerVersion) return;
    state.plans = plans;
    state.planError = problem;
    if (state.screen === 'plans') render();
  }

  function renderPlans() {
    const files = state.plans ?? [];
    const list = el('div', { class: 'plan-list', 'aria-live': 'polite' });
    if (state.planError) list.append(el('p', { role: 'alert', class: 'warning' }, state.planError));
    else if (!state.plans) list.append(el('p', { role: 'status' }, 'Finding workout plans…'));
    else if (!files.length) list.append(el('p', { class: 'empty' }, 'No Markdown workout plans found.'));
    for (const file of files) {
      const pick = button(file.title, () => openPlan(file), { className: 'plan-option' });
      pick.append(el('span', { class: 'secondary' }, file.path));
      list.append(pick);
    }
    const active = activePlans();
    const controls = { el, button };
    const splitControls = splitDraft
      ? renderSplitBuilder(controls, splitDraft, files, splitBusy, splitError, () => { splitDraft = undefined; splitError = ''; render(); }, createSplit, render)
      : renderSplitMenu(controls, splits, splitBusy, splitError, () => {
        splitDraft = { title: '', items: [], planPath: '' };
        splitError = '';
        render();
        app.querySelector<HTMLInputElement>('form input')?.focus();
      }, activateSplit, resetSplit);
    return el('section', { class: 'page' }, button('← Workout log', () => view('log'), { className: 'text-button' }),
      el('h1', {}, 'Workout plans'), el('p', { class: 'secondary' }, fullDate.format(asDate(workoutDate()))),
      ...active.map((use) => button(active.length === 1 ? 'View active plan' : `View ${use.plan.title ?? use.title}`,
        () => showActivePlan(use), { className: 'primary' })), splitControls, list);
  }

  function activeSplitUse(): PlanUse | undefined {
    const current = currentSplit(splits, localDate());
    if (current?.kind !== 'plan' || !current.attempt || splitPlan?.attempt !== current.attempt.id || splitPlan.path !== current.plan.path) return;
    return planUses?.split({ ...current.plan, date: current.attempt.started, plan: splitPlan.plan }, current.attempt.id);
  }

  function renderCurrentSplit() {
    if (!state.journal || preserveForm()) return;
    if (state.screen === 'log' || (state.screen === 'plans' && !splitDraft) || (state.screen === 'plan' && state.review?.splitAttempt)) render();
  }

  async function readSplitWorkout(file: PlanNote) {
    const result = await adapter.readPlan(file.path);
    if (!result.plan) throw new Error(result.issues?.map(({ line, message }) => `Line ${line}. ${message}`).join(' ') || 'The workout plan is unavailable.');
    return result.plan;
  }

  async function refreshSplitWorkout() {
    const current = currentSplit(splits, localDate());
    if (current?.kind !== 'plan' || !current.attempt || splitPlan?.attempt === current.attempt.id || splitPlanLoading === current.attempt.id) return;
    const id = current.attempt.id;
    splitPlanLoading = id;
    try {
      const plan = await readSplitWorkout(current.plan);
      const latest = currentSplit(splits, localDate());
      if (!mounted || latest?.kind !== 'plan' || latest.attempt?.id !== id) return;
      splitPlan = { attempt: id, path: current.plan.path, plan };
    } catch (error) {
      const latest = currentSplit(splits, localDate());
      if (mounted && latest?.kind === 'plan' && latest.attempt?.id === id) splitError = message(error);
    } finally {
      if (splitPlanLoading === id) splitPlanLoading = undefined;
      if (mounted) renderCurrentSplit();
    }
  }

  async function refreshSplits() {
    if (!mounted || splitBusy) return;
    const version = ++splitReadVersion;
    let snapshot: SplitSnapshot;
    try {
      snapshot = await adapter.loadSplits();
    } catch (error) {
      snapshot = { ...splits, issue: message(error) };
    }
    if (!mounted || version !== splitReadVersion || splitBusy) return;
    const changed = JSON.stringify(splits) !== JSON.stringify(snapshot);
    if (changed) {
      splits = snapshot;
      renderCurrentSplit();
    }
    await refreshSplitWorkout();
  }

  async function applySplit(
    save: () => Promise<SplitSnapshot>,
    after: (sameScreen: boolean) => void = () => undefined,
  ) {
    if (splitBusy) return;
    const navigation = navigationVersion;
    const draft = splitDraft;
    const sameScreen = () => navigationVersion === navigation && splitDraft === draft;
    splitBusy = true;
    splitError = '';
    splitReadVersion++;
    // Keep the document's focused form and unsaved fields in place while a split write is pending.
    // Consecutive positions can have identical titles. Expose the pending state
    // immediately so a second Skip cannot appear enabled and then be ignored.
    for (const control of app.querySelectorAll<HTMLButtonElement>('aside[aria-label="Training split"] button')) {
      control.disabled = true;
    }
    try {
      const updated = await save();
      if (!mounted) return;
      splits = updated;
      splitError = updated.issue ?? '';
      after(sameScreen());
    } catch (error) {
      if (!mounted) return;
      if (sameScreen()) splitError = message(error);
    } finally {
      splitBusy = false;
      if (mounted) {
        if (sameScreen() && state.screen === 'plans' && splitDraft) render();
        else renderCurrentSplit();
        void refreshSplits();
      }
    }
  }

  function createSplit() {
    if (!splitDraft) return Promise.resolve();
    const draft = splitDraft;
    const input: SplitDraft = { title: draft.title, items: draft.items.map((item) => ({ ...item })) };
    return applySplit(() => adapter.createSplit(input), (sameScreen) => {
      if (sameScreen && draft.title === input.title && JSON.stringify(draft.items) === JSON.stringify(input.items)) splitDraft = undefined;
    });
  }

  function activateSplit(note: SplitNote) {
    const expected = splitExpectation(splits, note.path);
    return applySplit(() => adapter.saveSplit({ ...expected, action: 'activate' }));
  }

  function resetSplit() {
    if (!splits.state) return;
    const expected = splitExpectation(splits, splits.state.path);
    return applySplit(() => adapter.saveSplit({ ...expected, action: 'reset' }));
  }

  function startSplitPosition() {
    const current = currentSplit(splits, localDate());
    if (current?.kind !== 'plan' || current.attempt || !splits.state) return;
    const expected = splitExpectation(splits, splits.state.path);
    return applySplit(async () => {
      const plan = await readSplitWorkout(current.plan);
      const updated = await adapter.saveSplit({ ...expected, action: 'start', position: current.position });
      const attempt = updated.state?.attempt;
      if (attempt && attempt.path === current.plan.path) splitPlan = { attempt: attempt.id, path: current.plan.path, plan };
      return updated;
    }, (sameScreen) => {
      const use = activeSplitUse();
      if (sameScreen && !preserveForm() && use) showActivePlan(use);
    });
  }

  function skipSplitPosition() {
    const current = currentSplit(splits, localDate());
    if ((current?.kind !== 'plan' && current?.kind !== 'rest') || !splits.state) return;
    const expected = splitExpectation(splits, splits.state.path);
    const use = activeSplitUse();
    return applySplit(() => adapter.saveSplit({ ...expected, action: 'skip', position: current.position }), () => {
      if (use && !splits.state?.attempt) planUses.clearSplit(use);
    });
  }

  function endSplitAttempt(use: Pick<PlanUse, 'splitAttempt'>, action: 'stop' | 'finish') {
    if (!use.splitAttempt || !splits.state) return;
    const expected = splitExpectation(splits, splits.state.path);
    const active = activeSplitUse();
    return applySplit(() => adapter.saveSplit({ ...expected, action, attempt: required(use.splitAttempt) }), (sameScreen) => {
      if (active && !splits.state?.attempt) planUses.clearSplit(active);
      if (sameScreen && state.screen === 'plan') view('log');
    });
  }

  function splitCard() {
    const current = currentSplit(splits, localDate());
    if (!current) return;
    const use = activeSplitUse();
    const showPlan = () => {
      if (use) showActivePlan(use);
      else void refreshSplitWorkout();
    };
    return renderSplitCard({ el, button }, current, splitBusy, splitError, (date) => fullDate.format(asDate(date)), {
      start: startSplitPosition, skip: skipSplitPosition, view: showPlan,
      stop: () => { if (current.kind === 'plan') return endSplitAttempt({ splitAttempt: current.attempt?.id }, 'stop'); },
      exercise: use && plannedExercise(use) ? () => openPlannedEntry(use) : undefined,
      done: use && !plannedExercise(use) ? () => finishPlanSection(use) : undefined,
    });
  }

  async function openPlan(file: PlanNote, start = false) {
    if (!mounted || state.saving) return;
    const active = activePlans().find(({ path }) => path === file.path);
    if (active && !start) { showActivePlan(active); return; }
    const current: ReviewedPlan = { ...file };
    state.review = current;
    view('plan');
    try { current.result = await adapter.readPlan(file.path); }
    catch (error) { current.error = message(error); }
    if (!mounted || state.screen !== 'plan' || state.review !== current) return;
    if (start && current.result?.plan) startPlan(current);
    else render();
  }

  function showActivePlan({ path, title, plan, splitAttempt }: PlanUse) {
    state.review = { path, title, result: { plan }, splitAttempt };
    view('plan');
  }

  function startPlan({ path, title, result }: ReviewedPlan) {
    if (!result?.plan) return;
    const date = workoutDate();
    const dated = journalData().datedPlans.some((note) => note.date === date && note.path === path);
    planUses.start({ date, path, title, plan: result.plan }, dated);
    view('log');
  }

  function movePlan(use: PlanUse, section: number, exercise = 0) {
    planUses.move(use, section, exercise);
    render();
  }

  function stopPlan(use: PlanUse) {
    if (use.splitAttempt) return endSplitAttempt(use, 'stop');
    planUses.stop(use);
    view('log');
  }

  function finishPlanSection(use: PlanUse) {
    const next = use.section + 1;
    if (next === use.plan.sections.length) {
      if (use.splitAttempt) return endSplitAttempt(use, 'finish');
      void stopPlan(use);
      app.querySelector<HTMLButtonElement>('.log-actions .primary')?.focus();
      return;
    }
    movePlan(use, next);
    if (state.screen === 'plan') app.querySelector<HTMLElement>('.current-section h2')?.focus();
    else [...app.querySelectorAll<HTMLElement>('.plan-banner')]
      .find((banner) => banner.dataset.planPath === use.path)?.querySelector<HTMLButtonElement>(':scope > button')?.focus();
  }

  function renderPlan() {
    const { result, title, path, error, splitAttempt } = required(state.review);
    const splitUse = splitAttempt ? activeSplitUse() : undefined;
    const active = splitAttempt ? (splitUse?.splitAttempt === splitAttempt ? splitUse : undefined) : activePlans().find((use) => use.path === path);
    const ended = splitAttempt && !active;
    const component = mount(PlanView, {
      target: app,
      props: {
        result: active ? { plan: active.plan } : ended ? undefined : result,
        title, sourcePath: path, renderMarkdown: adapter.renderPlanMarkdown, error: ended ? 'This training split attempt has ended.' : splitAttempt ? splitError : error, active: active ?? null,
        dateLabel: fullDate.format(asDate(workoutDate())),
        onBack: () => { if (!state.saving) view('log'); },
        onStartPlan: () => { if (!state.saving) void openPlan({ path, title }, true); },
        onStopPlan: () => { if (active && !state.saving) void stopPlan(active); },
        onMove: (section, exercise) => { if (active && !state.saving) movePlan(active, section, exercise); },
        onStartExercise: () => { if (active && !state.saving) openPlannedEntry(active); },
        onDone: () => { if (active && !state.saving) void finishPlanSection(active); },
      },
    });
    disposePlanView = () => { void unmount(component); };
  }

  function openPlannedEntry(use: PlanUse) {
    const exercise = plannedExercise(use);
    if (exercise) openEntry(exercise.exerciseId, use);
  }

  function openEntry(exerciseId?: string, planUse?: PlanUse) {
    const date = workoutDate();
    state.entry = { exerciseId, setId: makeDaySetId(date), planUse, date, loggedAt: date === localDate() ? new Date().toISOString() : undefined,
      selectedDate: Boolean(state.date), picker: { search: '', tags: new Set() } };
    view('entry');
    focusEntryField();
  }

  function focusEntryField() {
    const search = app.querySelector<HTMLInputElement>('.entry-form input[type="search"]');
    if (search) {
      search.focus();
      search.select();
      return;
    }
    const inputs = [...app.querySelectorAll<HTMLInputElement>('.entry-fields input:not(:disabled):not([readonly])')];
    (inputs.find((input) => input.required && input.value === '') ?? inputs[0])?.focus();
  }

  function selectEntryExercise(exerciseId?: string) {
    const entry = required(state.entry);
    state.entry = { ...entry, exerciseId, attempted: false, setId: makeDaySetId(entry.date) };
    view('entry');
    focusEntryField();
  }

  function renderEntry() {
    const entry = required(state.entry);
    const exercises = journalData().exercises.filter(({ archived }) => !archived);
    const exercise = exercises.find(({ id }) => id === entry.exerciseId);
    const heading = el('h1', {}, exercise?.name ?? 'Log a set');
    const page = el('section', { class: 'page' }, button('← Workout log', () => view('log'), { className: 'text-button' }));
    if (entry.date === journalData().today) page.append(restTimer);
    const dateLabel = entry.selectedDate ? el('p', { class: 'secondary' }, fullDate.format(asDate(entry.date))) : undefined;
    const form = el('form', { class: 'entry-form' });
    const error = el('p', { role: 'alert', class: 'warning', hidden: '' });
    if (!exercise) {
      page.append(heading);
      if (dateLabel) page.append(dateLabel);
      if (entry.planUse) {
        page.append(el('p', { class: 'warning' }, 'The planned exercise note is unavailable.'));
        return page;
      }
      const options: ExerciseChoice[] = [...exercises, ...journalData().starters];
      const suggestions = new Map<string, Suggestion>();
      const split = entry.date === journalData().today ? activeSplitUse() : undefined;
      const plans = [...(split ? [split] : []), ...activePlans(entry.date)];
      for (const use of plans) {
        const next = plannedExercise(use) ?? use.plan.sections.slice(use.section + 1)
          .find(({ exercises }) => exercises.length)?.exercises[0];
        if (next && !suggestions.has(next.exerciseId)) {
          suggestions.set(next.exerciseId, { rank: suggestions.size, label: 'Up next', status: 'next' });
        }
      }
      for (const { plan } of plans) {
        for (const { exercises } of plan.sections) {
          for (const { exerciseId } of exercises) {
            if (!suggestions.has(exerciseId)) {
              suggestions.set(exerciseId, { rank: suggestions.size, label: 'In active plan', status: 'planned' });
            }
          }
        }
      }
      const tags = [...new Map(options.flatMap(({ tags }) => tags.map((tag) => [tagKey(tag), tag]))).values()]
        .sort((a, b) => a.name.localeCompare(b.name));
      const choose = (option: ExerciseChoice, control: HTMLButtonElement) => {
        if (!option.starter) { selectEntryExercise(option.id); return; }
        void saveChange(control, error, () => adapter.addStarter(option.id), (saved) => {
          recordExercise(saved);
          if (!saved.archived) selectEntryExercise(saved.id);
          else render();
        });
      };
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        form.querySelector<HTMLButtonElement>('button.plan-option')?.click();
      });
      form.append(error, renderExercisePicker(options, entry.picker, choose, tags,
        loadingHistory ? undefined : (name) => openExerciseEditor(null, 'entry', name), suggestions));
      if (loadingHistory) updateEntryAfterLoad = () => {
        if (state.saving) return;
        const search = form.querySelector<HTMLInputElement>('input[type="search"]');
        const focused = search && document.activeElement === search;
        const selection = [search?.selectionStart, search?.selectionEnd] as const;
        render();
        if (focused) {
          const next = app.querySelector<HTMLInputElement>('input[type="search"]');
          next?.focus();
          next?.setSelectionRange(selection[0] ?? null, selection[1] ?? null);
        }
      };
      page.append(form);
      return page;
    }
    const actions = el('div', { class: 'plan-controls' });
    if (!entry.planUse) actions.append(button('Change exercise', () => selectEntryExercise(undefined)));
    if (adapter.openExerciseNote) actions.append(button('Open exercise note', () => adapter.openExerciseNote?.(exercise), { className: 'text-button' }));
    if (dateLabel) page.append(dateLabel);
    page.append(el('header', { class: 'entry-header' }, heading, actions.childElementCount ? actions : undefined));
    const currentSets = setsOnDay(days.on(entry.date), exercise.id);
    const previous = days.previous(entry.date, exercise.id);
    const last = previous ? setsOnDay(days.on(previous), exercise.id) : [];
    const latest = (currentSets.at(-1) ?? last.at(-1))?.set;
    const units = entryUnits(journalData().unit, journalData().measurementSystem, exercise);
    const fields = setFields(exercise.measurements, { weight: latest?.load && latest.load.mode !== 'bodyweight' && latest.load.unit === units.weightUnit ? latest.load.value : undefined },
      { ...units, weight: { mode: exercise.loadMode, unit: units.weightUnit } }, true);
    const submit = el('button', { type: 'submit', class: 'primary' }, 'Log set');
    // After a save the next form is already open. Start its timestamp on the
    // first measurement interaction, never when the form is auto-focused.
    const markEntry = () => {
      if (entry.date === localDate()) entry.loggedAt ??= new Date().toISOString();
    };
    fields.addEventListener('pointerdown', markEntry);
    fields.addEventListener('input', markEntry);
    fields.addEventListener('click', markEntry);
    const status = el('p', { class: 'secondary', role: 'status', hidden: '' });
    form.append(fields, submit, error, status);
    const instructions = entry.planUse ? entryNotes(entry.planUse) : undefined;
    if (instructions) form.append(instructions);
    const references = el('div');
    function showReferences(current: DaySet[], lastDate: string | undefined, earlier: DaySet[]) {
      visibleSets.clear();
      references.replaceChildren();
      if (current.length) references.append(el('section', { class: 'session-reference plan-section' },
        el('h2', {}, entry.date === journalData().today ? 'Today’s sets' : 'Sets on this day'), renderReferenceSets(current, exercise!)));
      if (lastDate && earlier.length) references.append(renderPreviousDay(lastDate, earlier, exercise!, units, form, markEntry));
    }
    showReferences(currentSets, previous, last);
    form.append(references);
    updateEntryAfterLoad = () => {
      const lastDate = days.previous(entry.date, exercise.id);
      showReferences(setsOnDay(days.on(entry.date), exercise.id), lastDate,
        lastDate ? setsOnDay(days.on(lastDate), exercise.id) : []);
    };
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (state.saving) return;
      markEntry();
      void logSet(entry, units, readSetFields(form, exercise.measurements), submit, error);
    });
    page.append(form);
    return page;
  }

  function renderReferenceSets(sets: DaySet[], exercise: ExerciseNote) {
    return el('ol', {}, ...sets.map(row => el('li', {},
      logMeasurements(row, el('span', {}, setValues(row.set, exercise).join(' · '))))));
  }

  function renderPreviousDay(date: string, sets: DaySet[], exercise: ExerciseNote, units: Required<MeasurementUnits>, form: HTMLFormElement, markEntry: () => void) {
    const { load, reps, durationSeconds, distance, elevationGain } = required(sets.at(-1)).set;
    const values = {
      weight: load && load.mode !== 'bodyweight'
        ? convertWeight(load.value, load.unit, units.weightUnit) : undefined,
      reps, time: durationSeconds,
      distance: distance && convertDistance(distance.value, distance.unit, units.distanceUnit),
      elevationGain: elevationGain && convertDistance(elevationGain.value, elevationGain.unit, units.elevationUnit),
    };
    const usable = exercise.measurements.filter((measurement) => values[measurement] !== undefined);
    const last = el('section', { class: 'last-session session-reference plan-section' }, el('h2', {}, 'Previous workout day'),
      el('time', { class: 'secondary', datetime: date }, date),
      renderReferenceSets(sets, exercise));
    if (usable.length) last.append(button('Use last set', () => {
      markEntry();
      for (const measurement of usable) inputFor(form, measurement).value = String(values[measurement]);
      inputFor(form, usable[0]).focus();
    }));
    return last;
  }

  function logSet(entry: Entry, units: Required<MeasurementUnits>, values: SetInputs, submit: HTMLButtonElement, error: HTMLElement) {
    const { date, selectedDate, exerciseId, setId, planUse } = entry;
    if (!exerciseId) return;
    const associateNotes = !days.on(date).length;
    const navigation = navigationVersion;
    const firstAttempt = !entry.attempted;
    entry.attempted = true;
    return saveChange(submit, error, () => adapter.saveSet({ date, selectedDate, workoutId: null, dayLog: true, exerciseId, setId, loggedAt: entry.loggedAt, values, units }, units.weightUnit, firstAttempt), (saved) => {
      recordWorkout(saved.checkedRecords ? { ...saved, personalRecordSetIds } : saved);
      if (associateNotes) noteDrafts.associate(date, saved.workout.id);
      const savedSet = saved.workout.sets.find(({ id }) => id === setId);
      if (planUse && savedSet && (!planUse.splitAttempt || planUse.splitAttempt === activeSplitUse()?.splitAttempt)) planUses.log(planUse, savedSet);
      if (saved.checkedRecords) {
        const current = workoutRevision;
        void saved.checkedRecords.then((records) => {
          if (!mounted || workoutRevision !== current) return;
          personalRecordSetIds = records;
          // Only patch visible rows. The next set or workout note may already be in progress.
          for (const [host, row] of visibleSets) updateRecordBadge(host, row);
          if (navigation === navigationVersion && savedSet && records[saved.workout.id]?.includes(setId)) celebrateRecord(savedSet);
        }).catch(() => undefined); // The automatic export reports any unreadable records.
      } else if (navigation === navigationVersion && saved.personalRecord && savedSet) celebrateRecord(savedSet);
      if (state.screen !== 'entry' || state.entry !== entry || !submit.isConnected) return;
      const splitUse = planUse?.splitAttempt ? activeSplitUse() : undefined;
      const nextPlanUse = planUse?.splitAttempt
        ? (splitUse?.splitAttempt === planUse.splitAttempt ? splitUse : undefined)
        : planUse && activePlans(date).find(({ path }) => path === planUse.path);
      state.entry = {
        ...entry, attempted: false, setId: makeDaySetId(date), loggedAt: undefined,
        planUse: nextPlanUse, exerciseId: (nextPlanUse && plannedExercise(nextPlanUse)?.exerciseId) ?? exerciseId,
      };
      render();
      focusEntryField();
      const status = app.querySelector<HTMLElement>('.entry-form [role="status"]');
      if (status && savedSet) {
        const savedExercise = journalData().exercises.find(({ id }) => id === savedSet.exerciseId);
        const name = state.entry.exerciseId === savedSet.exerciseId ? [] : [savedExercise?.name ?? savedSet.exerciseName];
        status.hidden = false;
        status.textContent = ['Set logged', ...name, ...setValues(savedSet, savedExercise)].join(' · ');
      }
    });
  }

  const editing = () => ['entry', 'edit-set', 'edit-exercise'].includes(state.screen);
  const preserveForm = () => state.saving || editing() || state.screen === 'export' || (state.screen === 'plans' && Boolean(splitDraft)) ||
    Boolean(app.querySelector('.session-notes form:focus-within'));

  async function flushVaultNotesRefresh(): Promise<void> {
    if (!mounted || loadingHistory || !vaultNotesRefreshPending || vaultNotesRefreshRunning || preserveForm()) return;
    vaultNotesRefreshPending = false;
    vaultNotesRefreshRunning = true;
    try {
      await reload(false, true);
    } finally {
      vaultNotesRefreshRunning = false;
      void flushVaultNotesRefresh();
    }
  }

  async function reload(force = false, background = false, refreshCsv = false) {
    if (!mounted || (loadingHistory && !historyError) || state.saving || (!force && editing())) return;
    const version = ++refreshVersion;
    const weeklyRequest = weeklyVersion;
    let openedWorkouts = loadingHistory ? state.journal?.workouts : undefined;
    historyError = undefined;
    try {
      const preview = state.journal ? undefined : (today: JournalData) => {
        if (!mounted || state.journal || version !== refreshVersion) return;
        loadingHistory = true;
        openedWorkouts = today.workouts;
        state.journal = { ...today };
        days = new WorkoutDays(today.workouts);
        render();
        markInteractive();
      };
      const journal = await adapter.loadJournal(refreshCsv, preview);
      if (!mounted) return;
      if (background && (version !== refreshVersion || preserveForm())) {
        vaultNotesRefreshPending = true;
        return;
      }
      if (version !== refreshVersion || (!openedWorkouts && (state.saving || (!force && editing())))) return;
      if (!restoredPlanUses) {
        const uses = new PlanUses(() => hostWindow.localStorage, journal.vaultKey);
        restoredPlanUses = uses.restore(journal.today, (path) => adapter.readPlan(path), journal.datedPlans).then(() => uses);
      }
      planUses = await restoredPlanUses;
      if (!mounted || version !== refreshVersion) {
        if (mounted && background) vaultNotesRefreshPending = true;
        return;
      }
      await planUses.refreshManual(state.date ?? journal.today, journal.datedPlans, (path) => adapter.readPlan(path));
      if (!mounted) return;
      if (background && (version !== refreshVersion || preserveForm())) {
        vaultNotesRefreshPending = true;
        return;
      }
      if (version !== refreshVersion || (!openedWorkouts && (state.saving || (!force && editing())))) return;
      const dateChanged = state.journal && journal.today !== journalData().today;
      const previousWorkouts = state.journal?.workouts;
      // A standalone directory reset can arrive during a sync write. Keep
      // last-good references for incomplete months, as on a path event.
      // Manual refresh, the warning list and export validation use live data.
      if (background && previousWorkouts && (journal.unreadable?.length || journal.unreadableMonths?.length)) {
        const skipped = new Set(journal.unreadable);
        const months = new Set(journal.unreadableMonths);
        const live = new Set(journal.workouts.map(file => file.workout.id));
        const keep = previousWorkouts.filter(file => (skipped.has(file.path) || months.has(file.workout.date.slice(0, 7))) && !live.has(file.workout.id));
        journal.workouts = journal.workouts.concat(keep).sort((a, b) => compareWorkouts(a.workout, b.workout));
      }
      const calendarChanged = updateCalendarWorkouts && (dateChanged || previousWorkouts?.length !== journal.workouts.length ||
        journal.workouts.some(({ workout }, index) => {
          const old = previousWorkouts[index].workout;
          return workout.date !== old.date || workout.sets.length !== old.sets.length;
        }));
      if (openedWorkouts && previousWorkouts !== openedWorkouts) {
        // A save can land on either side of the initial history read. Prefer the
        // freshly read file if it already includes the local appends and sync edits.
        const original = new Set(openedWorkouts);
        const fresh = new Map(journal.workouts.map((file) => [file.path, file]));
        for (const file of previousWorkouts ?? []) {
          if (original.has(file)) continue;
          const loaded = fresh.get(file.path);
          const ids = new Set(loaded?.workout.sets.map(({ id }) => id));
          if (!loaded || file.workout.sets.some(({ id }) => !ids.has(id))) fresh.set(file.path, file);
        }
        journal.workouts = [...fresh.values()].sort((a, b) => compareWorkouts(a.workout, b.workout));
      }
      loadingHistory = false;
      workoutRevision++;
      state.journal = { ...journal };
      days = new WorkoutDays(journal.workouts);
      progressIndex = undefined;
      for (const exercise of exercisesSavedDuringLoad.values()) recordExercise(exercise);
      exercisesSavedDuringLoad.clear();
      personalRecordSetIds = exactRepRecordIds(workouts());
      if (version === refreshVersion) {
        if (openedWorkouts && preserveForm()) {
          navigation.hidden = false;
          refreshRestTimer();
          updateEntryAfterLoad?.();
          return;
        }
        if (state.screen === 'progress') openProgress();
        else if (state.screen === 'weekly') {
          if (weeklyRequest === weeklyVersion) {
            weeklyVersion++;
            weekly = { week: weekly.week, report: weeklyCardioReport(journal, journal.today, weekly.week) };
            render();
          }
        }
        else if (background && updateExerciseList) updateExerciseList();
        else if (background && calendarChanged) updateCalendarWorkouts?.();
        else if (!background || state.screen !== 'calendar') render();
      }
    } catch (error) {
      if (mounted && background && (version !== refreshVersion || preserveForm())) {
        vaultNotesRefreshPending = true;
        return;
      }
      if (!mounted || version !== refreshVersion) return;
      if (openedWorkouts) {
        historyError = message(error);
        restoredPlanUses = undefined;
        if (!preserveForm()) render();
        return;
      }
      if (background && state.screen === 'calendar') return;
      disposeScreen();
      app.setAttribute('aria-busy', 'false');
      app.replaceChildren(el('p', { class: 'warning', role: 'alert' }, message(error)));
    }
  }

  function setMeasurementSystem(system: MeasurementSystem) {
    if (!mounted || !state.journal || journalData().measurementSystem === system) return;
    journalData().measurementSystem = system;
    journalData().unit = journalWeightUnit(system);
    if (state.screen === 'progress') void openProgress();
    else if (!preserveForm() && state.screen !== 'settings') render();
  }

  const ready = Promise.all([reload(false, false, true), refreshSplits()]).then(() => { markInteractive(); void flushVaultNotesRefresh(); });
  function refreshSplitDay() {
    if (state.journal && journalData().today !== localDate()) {
      vaultNotesRefreshPending = true;
      void flushVaultNotesRefresh();
    }
    void refreshSplits();
  }
  function scheduleMidnight() {
    const now = new Date();
    const nextDay = new Date(now);
    nextDay.setHours(24, 0, 0, 25);
    midnightTimer = hostWindow.setTimeout(() => {
      refreshSplitDay();
      scheduleMidnight();
    }, nextDay.getTime() - now.getTime());
  }
  function refreshOnVisibility() {
    refreshRestTimer();
    if (!document.hidden) refreshSplitDay();
  }
  scheduleMidnight();
  document.addEventListener('visibilitychange', refreshOnVisibility);
  hostWindow.addEventListener('focus', refreshSplitDay);
  const stopWatchingSplits = adapter.watchSplits?.(() => { void refreshSplits(); });
  let workoutRefresh = Promise.resolve();
  function refreshWorkoutFiles(paths: string[] | null): Promise<void> {
    const refresh = workoutRefresh.then(async () => {
      await ready;
      if (!mounted || !state.journal) return;
      // A reset may also change exercise notes, preferences or CSV partitions.
      // Use the same draft-safe full refresh as an Obsidian vault notification.
      if (paths === null) vaultNotesRefreshPending = true;
      // While a set is being entered, update the reference list without
      // replacing the form. Defer the rest of a full reload until navigation.
      if ((paths === null && !updateEntryAfterLoad) || state.screen === 'weekly' || !adapter.readWorkoutFiles) {
        vaultNotesRefreshPending = true;
        await flushVaultNotesRefresh();
        return;
      }
      let changed: Awaited<ReturnType<NonNullable<JournalAdapter['readWorkoutFiles']>>>;
      let revision: number;
      do {
        revision = workoutRevision;
        changed = await adapter.readWorkoutFiles(paths);
      } while (mounted && revision !== workoutRevision);
      if (!mounted) return;
      const { files, unreadable } = changed;
      const skipped = new Set(unreadable);
      const months = new Set(changed.unreadableMonths);
      const previous = journalData().workouts;
      const requested = paths && new Set(paths);
      const replaced = new Map(previous.filter(({ path, workout }) => !skipped.has(path) && !months.has(workout.date.slice(0, 7)) && (!requested || requested.has(path)))
        .map(({ path, workout }) => [path, workout]));
      if (replaced.size === files.length && files.every(({ path, workout }) =>
        JSON.stringify(replaced.get(path)) === JSON.stringify(workout))) return;
      const merged = [...previous.filter(({ path }) => !replaced.has(path)), ...files]
        .sort((a, b) => compareWorkouts(a.workout, b.workout));
      if (new Set(merged.map(({ workout }) => workout.id)).size !== merged.length) {
        vaultNotesRefreshPending = true;
        await flushVaultNotesRefresh();
        return;
      }
      if (vaultNotesRefreshRunning) vaultNotesRefreshPending = true;
      refreshVersion++;
      workoutRevision++;
      journalData().workouts = merged;
      days = new WorkoutDays(merged);
      progressIndex = undefined;
      personalRecordSetIds = exactRepRecordIds(workouts());
      refreshRestTimer();
      if (updateEntryAfterLoad && !state.saving) updateEntryAfterLoad();
      else if (updateCalendarWorkouts) updateCalendarWorkouts();
      else if (state.screen === 'progress' && !preserveForm()) openProgress();
      else if (state.screen === 'log' && !preserveForm()) render();
    });
    workoutRefresh = refresh.catch(() => undefined);
    return refresh;
  }
  const stopWatchingWorkouts = adapter.watchWorkoutFiles?.(refreshWorkoutFiles);
  return {
    interactive,
    setRestTimerEnabled,
    ready,
    async showToday() {
      await interactive;
      if (!mounted || !state.journal) return;
      if (state.saving && state.screen === 'entry' && app.querySelector('.entry-fields')) showTodayPending = true;
      else goToday();
    },
    async openProgress(exerciseId) {
      await ready;
      if (mounted && state.journal) openProgress(exerciseId, null);
    },
    async openExport() {
      await ready;
      if (mounted && state.journal) view('export');
    },
    async openPlan(file, start = false) {
      await ready;
      if (state.journal) await openPlan(file, start);
    },
    reload,
    usesManualPlan: path => Boolean(state.journal && planUses?.usesManualPlan(workoutDate(), path)),
    refreshWorkoutFiles,
    async refreshVaultNotes() {
      await ready;
      vaultNotesRefreshPending = true;
      await flushVaultNotesRefresh();
    },
    setMeasurementSystem,
    dispose() {
      mounted = false;
      stopWatchingWorkouts?.();
      stopWatchingSplits?.();
      document.removeEventListener('visibilitychange', refreshOnVisibility);
      hostWindow.removeEventListener('focus', refreshSplitDay);
      hostWindow.clearTimeout(midnightTimer);
      disposeSyncIndicator?.();
      hostWindow.clearTimeout(toastTimer);
      disposeScreen();
      root.querySelector('dialog.rj-history')?.remove();
      menuResize.disconnect();
      root.replaceChildren();
      root.classList.remove('rep-journal-modern');
    },
  };
}
