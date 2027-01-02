import { FileSystemAdapter, MarkdownView, Notice, Platform, Plugin, PluginSettingTab, requireApiVersion, setIcon, Setting, TFolder, type Events, type SettingDefinitionItem, type TAbstractFile, type TFile, type WorkspaceLeaf } from 'obsidian';
import { isWorkoutFilePath, journalFolder, journalSettingsFile, normalizeJournalFolder, parseJournalSettings, readJournalFolder, readMeasurementSystem, readRestTimerEnabled } from './journal-paths.ts';
import { automaticCsvLockTarget, updateDesktopJournalFile, withDesktopAutomaticCsvLock, writeDesktopJournalSettings } from './desktop-journal-settings.ts';
import { errorMessage, isRecord, isUnit, makeId, type ExerciseNote, type WeightUnit } from './model.ts';
import { MODERN_JOURNAL_VIEW, ModernJournalView, type JournalScreen } from './modern-journal-view.ts';
import { createObsidianJournalAdapter } from './obsidian-journal-adapter.ts';
import { drawObsidianStrengthChart, drawObsidianWeeklyCardio, drawObsidianWeeklyVolumeChart } from './obsidian-strength-chart.ts';
import { renderProgressSvg } from './progress-svg.ts';
import { runProgressCli } from './progress-cli.ts';
import { affectsExerciseNotes } from './repo/exercise-repository.ts';
import { affectsDatedPlanFolder, datedPlanDate } from './repo/plan-repository.ts';
import { MonthHistory } from './month-history.ts';
import { desktopHost, mobileHost, type MonthHost } from './month-host.ts';
import { LedgerRepository } from './repository.ts';
import { excludesWorkoutJson, jsonSyncSetting, mountSyncIndicator } from './obsidian-sync.ts';
import { defaultMeasurementSystem, isMeasurementSystem, journalWeightUnit, type MeasurementSystem } from './units.ts';
import { installGarminPrompt } from './garmin-prompt.ts';
import { splitFolder } from './training-split.ts';
import garminPrompt from '../prompts/rep-journal-garmin/SKILL.md';

const legacyView = 'set-ledger-workout-view';
declare const require: (id: 'node:fs/promises') => typeof import('node:fs/promises');

export default class RepJournalPlugin extends Plugin {
  private opening = false;
  private tidyingExerciseNotes = false;
  private preferences: Record<string, unknown> = {};
  private settingsWrites: Promise<unknown> = Promise.resolve();
  private sharedMeasurementSystem?: MeasurementSystem;
  restTimerEnabled = true;
  private repository?: LedgerRepository;
  private adapter?: ReturnType<RepJournalPlugin['createAdapter']>;

  get journalFolder(): string {
    return this.repository?.root ?? '';
  }

  get measurementSystem(): MeasurementSystem {
    return this.sharedMeasurementSystem ?? defaultMeasurementSystem(this.weightUnit);
  }

  get showWorkoutOnNewTab(): boolean {
    return this.preferences.showWorkoutOnNewTab !== false;
  }

  private get weightUnit(): WeightUnit {
    const unit = this.preferences.weightUnit;
    return isUnit(unit) ? unit : 'lb';
  }

  async onload(): Promise<void> {
    const stored: unknown = await this.loadData();
    if (isRecord(stored)) this.preferences = stored;
    try {
      const settings = await this.readJournalSettings();
      const folder = readJournalFolder(settings);
      this.sharedMeasurementSystem = readMeasurementSystem(settings, defaultMeasurementSystem(this.weightUnit));
      this.restTimerEnabled = readRestTimerEnabled(settings);
      this.repository = this.createRepository(folder);
    } catch (error: unknown) {
      new Notice(`Could not read ${journalSettingsFile}. ${errorMessage(error)}`);
    }
    this.adapter = this.createAdapter();
    this.registerProgressCli();
    const createJournalView = (leaf: WorkspaceLeaf): ModernJournalView =>
      new ModernJournalView(leaf, this.adapter, this.manifest.name);
    this.registerView(MODERN_JOURNAL_VIEW, createJournalView);
    // Restore saved layouts from the Set Ledger preview using the shared journal.
    this.registerView(legacyView, createJournalView);
    this.watchJournalNotes();
    this.addSettingTab(new RepJournalSettings(this));
    this.addRibbonIcon('dumbbell', 'Open workout log', () => { void this.openModern(); });
    this.app.workspace.onLayoutReady(() => this.syncWorkoutButtons());
    this.registerEvent(this.app.workspace.on('layout-change', () => this.syncWorkoutButtons()));
    this.register(() => this.syncWorkoutButtons(false));
    this.addCommand({ id: 'open-workout-log', name: 'Open workout log', callback: () => { void this.openModern(); } });
    this.addCommand({
      id: 'refresh-workout-log', name: 'Refresh workout log', callback: () => {
        const view = this.app.workspace.getActiveViewOfType(ModernJournalView);
        if (view) void view.refresh();
        else void this.openView((journal) => journal.refresh());
      },
    });
    this.addCommand({ id: 'open-exercise-progress', name: 'Open exercise progress', callback: () => { void this.openModern('progress'); } });
    this.addCommand({ id: 'open-workout-export', name: 'Open workout export', callback: () => { void this.openModern('export'); } });
    this.addCommand({
      id: 'start-workout-plan', name: 'Start workout plan from current note', checkCallback: (checking) => {
        const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
        if (!file) return false;
        if (!checking) void this.startPlan(file);
        return true;
      },
    });
    this.addCommand({ id: 'tidy-exercise-notes', name: 'Tidy exercise notes', callback: () => {
      if (this.repository) void this.tidyExerciseNotes(this.repository);
      else new Notice('Set a valid journal folder in the plugin settings.');
    } });
  }

  async updateShowWorkoutOnNewTab(enabled: boolean): Promise<void> {
    const preferences = { ...this.preferences, showWorkoutOnNewTab: enabled };
    await this.saveData(preferences);
    this.preferences = preferences;
    this.syncWorkoutButtons();
  }

  private syncWorkoutButtons(enabled = this.showWorkoutOnNewTab): void {
    for (const leaf of this.app.workspace.getLeavesOfType('empty')) {
      // Obsidian renders the action list inside its empty view. Other layouts may omit it.
      const list = leaf.view.containerEl.querySelector<HTMLElement>('.empty-state-action-list');
      if (!list) continue;
      const existing = list.querySelector('.rep-journal-workout-action');
      if (!enabled) {
        existing?.remove();
        continue;
      }
      if (existing) continue;
      const button = list.createEl('button', {
        cls: 'text-icon-button tappable mod-pill empty-state-action rep-journal-workout-action',
        type: 'button',
      });
      setIcon(button.createSpan({ cls: 'text-button-icon' }), 'dumbbell');
      button.createSpan({ cls: 'text-button-label', text: 'Workout' });
      button.addEventListener('click', () => { void this.openModern('today', leaf); });
    }
  }

  private registerProgressCli(): void {
    if (requireApiVersion('1.12.2')) {
      this.registerCliHandler('rep-journal:progress', 'Read exercise progress from the journal', {
        exercise: { value: '<name, alias, or ID>', description: 'Exercise to look up', required: true },
        since: { value: '<YYYY-MM-DD>', description: 'Include sessions on or after this date' },
        format: { value: 'text|json|svg', description: 'Output format (default: text)' },
        chart: { value: 'strength|weekly-sets|weekly-reps|weekly-weight|weekly-comparison', description: 'Chart to export as SVG (default: strength)' },
        range: { value: '1W|1M|3M|6M|1Y|Max', description: 'Date range for the strength chart' },
      }, ({ exercise, since, format, chart, range }) => runProgressCli({ exercise, since, format, chart, range }, async () => {
        const settings = await this.readJournalSettings();
        const repository = this.createRepository(readJournalFolder(settings), false);
        const unit = journalWeightUnit(readMeasurementSystem(settings, defaultMeasurementSystem(this.weightUnit)));
        return { data: await repository.read({ fresh: true }), unit };
      }, request => renderProgressSvg(activeDocument, request)));
    }
  }

  private createRepository(root: string, capture = true): LedgerRepository {
    const { vault } = this.app;
    const checkFolder = async () => readJournalFolder(await this.readJournalSettings()) === root;
    const history = (host: MonthHost | undefined) => {
      if (!host || !capture) return;
      const context = new MonthHistory(root, host, async () => (await this.readJournalSettings()).fileHistory !== false,
        fileHistory => this.updateSharedSettings({ fileHistory }), message => { new Notice(message); },
        delay => new Promise(resolve => { window.setTimeout(resolve, delay); }));
      this.register(() => { void context.dispose(); });
      return context;
    };
    const { adapter } = vault;
    if (Platform.isDesktop && adapter instanceof FileSystemAdapter) {
      const fs = require('node:fs/promises');
      const wait = (delay: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, delay); });
      return new LedgerRepository(vault, root, this.desktopVaultStat(), async (path) => /\.(?:csv|rj)$/.test(path)
        ? new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(adapter.getFullPath(path)))
        : fs.readFile(adapter.getFullPath(path), 'utf8'),
        {
          dayWorkout: (path, update) => updateDesktopJournalFile(fs, adapter.getFullPath(path), { label: path, waitForLock: true }, makeId(), wait, update),
          withAutomaticCsvLock: (write) => withDesktopAutomaticCsvLock(fs, adapter.getFullPath(automaticCsvLockTarget), wait, write),
        }, checkFolder, history(desktopHost(fs, path => adapter.getFullPath(path), makeId, wait)));
    }
    return new LedgerRepository(vault, root, undefined, undefined, undefined, checkFolder, history(mobileHost(vault)));
  }

  private desktopVaultStat() {
    const { adapter } = this.app.vault;
    return Platform.isDesktop && adapter instanceof FileSystemAdapter
      ? (path: string) => require('node:fs/promises').lstat(adapter.getFullPath(path), { bigint: true })
      : undefined;
  }

  private createAdapter() {
    const repository = this.repository;
    if (!repository) return;
    const vault = this.app.vault;
    const disk = vault.adapter;
    const splits = splitFolder(repository.root);
    const vaultKey = vault.adapter instanceof FileSystemAdapter ? vault.adapter.getBasePath() : vault.getName();
    const adapter = createObsidianJournalAdapter(vault, repository, {
      vaultKey: repository.root === journalFolder ? `obsidian:${vaultKey}` : JSON.stringify(['obsidian', vaultKey, repository.root]),
      statFile: this.desktopVaultStat(),
      writeSplitState: Platform.isDesktop && disk instanceof FileSystemAdapter ? async (path, update) => {
        await updateDesktopJournalFile(require('node:fs/promises'), disk.getFullPath(path), { label: path }, makeId(),
          (delay) => new Promise<void>((resolve) => { window.setTimeout(resolve, delay); }), update);
      } : undefined,
      watchSplits: (refresh) => {
        let timer: number | undefined;
        const changed = (path: unknown) => {
          if (typeof path !== 'string' || (path !== splits && !path.startsWith(`${splits}/`))) return;
          window.clearTimeout(timer);
          timer = window.setTimeout(refresh, 100);
        };
        const events: Events = vault;
        const subscriptions = [
          events.on('raw', changed),
          vault.on('create', (file) => changed(file.path)),
          vault.on('modify', (file) => changed(file.path)),
          vault.on('delete', (file) => changed(file.path)),
          vault.on('rename', (file, previous) => { changed(file.path); changed(previous); }),
        ];
        return () => {
          window.clearTimeout(timer);
          subscriptions.forEach((subscription) => vault.offref(subscription));
        };
      },
      weightUnit: () => this.weightUnit,
      measurementSystem: async () => (await this.refreshDisplaySettings()).measurementSystem,
      displaySettings: () => this.refreshDisplaySettings(),
      reportExportError: (error) => { new Notice(`Could not update the automatic CSV. ${errorMessage(error)}`); },
      openExerciseNote: (exercise) => { void this.openExerciseNote(exercise); },
    });
    return { ...adapter, drawStrengthChart: drawObsidianStrengthChart, drawWeeklyCardio: drawObsidianWeeklyCardio,
      drawWeeklyVolumeChart: drawObsidianWeeklyVolumeChart,
      mountSyncIndicator: (nav: HTMLElement) => mountSyncIndicator(this.app, nav) };
  }

  private journalViews(): ModernJournalView[] {
    const { workspace } = this.app;
    const leaves = new Set([...workspace.getLeavesOfType(MODERN_JOURNAL_VIEW), ...workspace.getLeavesOfType(legacyView)]);
    return [...leaves].map(({ view }) => view).filter((view) => view instanceof ModernJournalView);
  }

  async updateJournalFolder(value: string): Promise<void> {
    const root = normalizeJournalFolder(value);
    const previous = this.journalFolder;
    if (root === previous) return;
    const overlapsExercises = (inner: string, outer: string): boolean =>
      `${inner.toLowerCase()}/`.startsWith(`${outer.toLowerCase()}/exercises/`);
    if (previous && (overlapsExercises(root, previous) || overlapsExercises(previous, root))) {
      throw new Error('Choose a journal folder outside the other journal’s Exercises folder.');
    }
    const repository = this.createRepository(root);
    await this.updateSharedSettings({ journalFolder: root });
    await this.repository?.history?.dispose();
    this.repository = repository;
    const adapter = this.createAdapter();
    this.adapter = adapter;
    await Promise.all(this.journalViews().map((view) => view.setAdapter(adapter)));
  }

  private updateSharedSettings(changes: Record<string, unknown>): Promise<void> {
    const pending = this.settingsWrites.catch(() => undefined).then(() => this.publishJournalSettings(changes));
    this.settingsWrites = pending;
    return pending;
  }

  private async publishJournalSettings(changes: Record<string, unknown>): Promise<void> {
    const { adapter } = this.app.vault;
    const content = (settings: Record<string, unknown>) => `${JSON.stringify({ ...settings, ...changes }, null, 2)}\n`;
    if (Platform.isDesktop && adapter instanceof FileSystemAdapter) {
      // The desktop vault adapter's rename refuses an existing destination.
      const hostWindow = window;
      await writeDesktopJournalSettings(require('node:fs/promises'), adapter.getFullPath(journalSettingsFile), changes, makeId(),
        (delay) => new Promise<void>((resolve) => { hostWindow.setTimeout(resolve, delay); }));
      return;
    }
    if (await adapter.exists(journalSettingsFile)) {
      await adapter.process(journalSettingsFile, (text) => content(parseJournalSettings(text)));
    } else await adapter.write(journalSettingsFile, content({}));
  }

  private async readJournalSettings(): Promise<Record<string, unknown>> {
    const { adapter } = this.app.vault;
    if (!await adapter.exists(journalSettingsFile)) return {};
    return parseJournalSettings(await adapter.read(journalSettingsFile));
  }

  private watchJournalNotes(): void {
    const { vault } = this.app;
    const hostWindow = window;
    let timer: number | undefined;
    const refresh = (): void => {
      hostWindow.clearTimeout(timer);
      timer = hostWindow.setTimeout(() => {
        timer = undefined;
        for (const view of this.journalViews()) void view.refreshVaultNotes();
      }, 100);
    };
    const affectsPlan = (path: string, root: string) => !!datedPlanDate(path, root) ||
      (/\.md$/i.test(path) && this.journalViews().some(view => view.usesManualPlan(path)));
    const affects = (file: TAbstractFile, path = file.path): boolean => {
      const root = this.repository?.root;
      return !!root && (affectsExerciseNotes(file, root, path) ||
        (file instanceof TFolder ? affectsDatedPlanFolder(path, root) : affectsPlan(path, root)));
    };
    const onChange = (file: TAbstractFile): void => {
      this.adapter?.recordChanged(file.path);
      if (affects(file)) refresh();
    };
    let workoutTimer: number | undefined;
    const onWorkoutPath = (path: unknown): void => {
      if (typeof path !== 'string' || !this.repository) return;
      const root = this.repository.root;
      if (!(path.startsWith(root + '/Workouts/') && /\.(?:csv|rj)$/i.test(path)) && !isWorkoutFilePath(path, root)) return;
      // A table event may invalidate any number of logical sessions.
      if (workoutTimer !== undefined) return;
      workoutTimer = hostWindow.setTimeout(() => {
        workoutTimer = undefined;
        for (const view of this.journalViews()) void view.refreshWorkoutFiles(null).catch(() => undefined);
      }, 150);
    };
    // Raw adapter notifications also cover files absent from Obsidian's file index.
    const events: Events = vault;
    this.registerEvent(events.on('raw', (path: unknown) => {
      if (typeof path !== 'string') return;
      this.adapter?.recordChanged(path);
      // A same-size replacement can preserve mtime and suppress the modify event.
      const root = this.repository?.root;
      if (path === journalSettingsFile || (root && (path.startsWith(root + '/Exercises/') && path.endsWith('.md') ||
          affectsPlan(path, root)))) refresh();
      onWorkoutPath(path);
    }));
    const onFileChange = (file: TAbstractFile): void => {
      onChange(file);
      onWorkoutPath(file.path);
    };
    this.registerEvent(vault.on('create', onFileChange));
    this.registerEvent(vault.on('modify', onFileChange));
    this.registerEvent(vault.on('delete', onFileChange));
    this.registerEvent(vault.on('rename', (file, oldPath) => {
      this.adapter?.recordChanged(oldPath);
      this.adapter?.recordChanged(file.path);
      onWorkoutPath(oldPath);
      onWorkoutPath(file.path);
      if (affects(file) || affects(file, oldPath)) refresh();
    }));
    this.register(() => hostWindow.clearTimeout(timer));
    this.register(() => hostWindow.clearTimeout(workoutTimer));
  }

  private async tidyExerciseNotes(repository: LedgerRepository): Promise<void> {
    if (this.tidyingExerciseNotes) return;
    this.tidyingExerciseNotes = true;
    try {
      const result = await repository.tidyExerciseNotes((file, path) => this.app.fileManager.renameFile(file, path));
      const summary = `Exercise notes: ${result.renamed} renamed, ${result.guidesAdded} updated with guide links.`;
      const issues = result.issues.length ? ` ${result.issues.length} need attention. ${result.issues[0]}` : '';
      new Notice(summary + issues, issues ? 10000 : 6000);
    } catch (error: unknown) {
      new Notice(`Could not tidy exercise notes. ${errorMessage(error)}`);
    } finally {
      this.tidyingExerciseNotes = false;
    }
  }

  private async refreshDisplaySettings() {
    const settings = await this.readJournalSettings();
    this.sharedMeasurementSystem = readMeasurementSystem(settings, defaultMeasurementSystem(this.weightUnit));
    this.restTimerEnabled = readRestTimerEnabled(settings);
    return { measurementSystem: this.sharedMeasurementSystem, restTimerEnabled: this.restTimerEnabled };
  }

  async updateRestTimerEnabled(enabled: boolean): Promise<void> {
    await this.updateSharedSettings({ restTimerEnabled: enabled });
    this.restTimerEnabled = enabled;
    for (const view of this.journalViews()) view.setRestTimerEnabled(enabled);
  }

  async updateMeasurementSystem(system: MeasurementSystem): Promise<void> {
    await this.updateSharedSettings({ measurementSystem: system });
    this.sharedMeasurementSystem = system;
    for (const view of this.journalViews()) view.setMeasurementSystem(system);
  }

  private openModern(screen: JournalScreen = 'today', emptyLeaf?: WorkspaceLeaf): Promise<void> {
    return this.openView((view) => { void view.showScreen(screen); }, emptyLeaf);
  }

  private startPlan(file: TFile): Promise<void> {
    return this.openView((view) => view.startPlan(file));
  }

  private async openExerciseNote(exercise: ExerciseNote): Promise<void> {
    try {
      const file = this.app.vault.getFileByPath(exercise.path);
      if (!file) throw new Error('The note may have moved. Refresh the workout log and try again.');
      await this.app.workspace.getLeaf('tab').openFile(file, { active: true });
    } catch (error: unknown) {
      new Notice(`Could not open the exercise note. ${errorMessage(error)}`);
    }
  }

  private async openView(open: (view: ModernJournalView) => void | Promise<void>, emptyLeaf?: WorkspaceLeaf): Promise<void> {
    if (this.opening) return;
    this.opening = true;
    try {
      const workspace = this.app.workspace;
      let leaf = workspace.getLeavesOfType(MODERN_JOURNAL_VIEW)[0] ?? workspace.getLeavesOfType(legacyView)[0];
      if (!leaf) {
        leaf = emptyLeaf ?? workspace.getLeaf('tab');
        await leaf.setViewState({ type: MODERN_JOURNAL_VIEW, active: true });
      }
      await workspace.revealLeaf(leaf);
      workspace.setActiveLeaf(leaf, { focus: true });
      if (leaf.view instanceof ModernJournalView) await open(leaf.view);
    } catch (error: unknown) {
      new Notice(`Could not open the workout log. ${errorMessage(error)}`);
    } finally {
      this.opening = false;
    }
  }
}

const measurementSetting = { name: 'Measurement system', desc: 'Sets default units for new sets, workout history, and estimated 1RM.' };
const restTimerSetting = { name: 'Rest timer', desc: 'Show elapsed minutes and seconds since your last set.' };
const workoutButtonSetting = { name: 'Workout button on new tabs', desc: 'Show a shortcut to the workout log on empty tabs.' };
const folderSetting = { name: 'Journal folder', desc: 'Path relative to the vault. Saving opens that journal in all workout log tabs.' };
const garminSetting = { name: 'Garmin agent integration', desc: 'Install the Garmin sync prompt for local agents in this vault. For regular updates, give your agent access to a Garmin Connect Personal API key.' };

class RepJournalSettings extends PluginSettingTab {
  constructor(private readonly journal: RepJournalPlugin) {
    super(journal.app, journal);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      { ...jsonSyncSetting, visible: () => excludesWorkoutJson(this.app) },
      { ...folderSetting, render: (setting) => { this.addJournalFolderControl(setting); } },
      { ...measurementSetting, render: (setting) => { this.addMeasurementSystemControl(setting); } },
      { ...restTimerSetting, render: (setting) => { this.addRestTimerControl(setting); } },
      { ...workoutButtonSetting, render: (setting) => { this.addWorkoutButtonControl(setting); } },
      ...(Platform.isDesktop ? [{ ...garminSetting, render: (setting: Setting) => { this.addGarminControl(setting); } }] : []),
    ];
  }

  display(): void {
    this.containerEl.empty();
    if (excludesWorkoutJson(this.app)) new Setting(this.containerEl).setName(jsonSyncSetting.name).setDesc(jsonSyncSetting.desc);
    this.addJournalFolderControl(new Setting(this.containerEl).setName(folderSetting.name).setDesc(folderSetting.desc));
    this.addMeasurementSystemControl(new Setting(this.containerEl).setName(measurementSetting.name).setDesc(measurementSetting.desc));
    this.addRestTimerControl(new Setting(this.containerEl).setName(restTimerSetting.name).setDesc(restTimerSetting.desc));
    this.addWorkoutButtonControl(new Setting(this.containerEl).setName(workoutButtonSetting.name).setDesc(workoutButtonSetting.desc));
    if (Platform.isDesktop) this.addGarminControl(new Setting(this.containerEl).setName(garminSetting.name).setDesc(garminSetting.desc));
  }

  private addGarminControl(setting: Setting): void {
    setting.addButton((button) => button.setButtonText('Enable or repair').onClick(async () => {
      button.setDisabled(true);
      try {
        const adapter = this.app.vault.adapter;
        if (Platform.isDesktop && adapter instanceof FileSystemAdapter) {
          const preserved = await installGarminPrompt(require('node:fs/promises'), adapter.getBasePath(), garminPrompt);
          if (preserved.length) new Notice('Kept existing files or links at ' + preserved.join(', ') + '. Check these locations before using the Garmin prompt.', 12000);
          else new Notice('Garmin prompt ready. Start a new agent chat at the vault root.');
        } else {
          new Notice('Open a local desktop vault to install the prompt.');
        }
      } catch (error: unknown) {
        new Notice(`Could not install the Garmin prompt. ${errorMessage(error)}`);
      } finally {
        button.setDisabled(false);
      }
    }));
  }

  private addJournalFolderControl(setting: Setting): void {
    let value = this.journal.journalFolder;
    setting.addText((control) => {
      control.setPlaceholder(journalFolder).setValue(value).onChange((next) => { value = next; });
      control.inputEl.setAttribute('aria-label', folderSetting.name);
      setting.addButton((button) => {
        button.setButtonText('Save folder').onClick(async () => {
          button.setDisabled(true);
          control.setDisabled(true);
          try {
            await this.journal.updateJournalFolder(value);
            value = this.journal.journalFolder;
            control.setValue(value);
          } catch (error: unknown) {
            new Notice(`Could not save the journal folder. ${errorMessage(error)}`);
          } finally {
            control.setDisabled(false);
            button.setDisabled(false);
          }
        });
      });
    });
  }

  private addMeasurementSystemControl(setting: Setting): void {
    setting.addDropdown((control) => {
      control.addOption('imperial', 'Imperial (lb, mi, ft)').addOption('metric', 'Metric (kg, km, m)').setValue(this.journal.measurementSystem);
      control.selectEl.setAttribute('aria-label', measurementSetting.name);
      control.onChange(async (system) => {
        if (!isMeasurementSystem(system)) return;
        control.setDisabled(true);
        try {
          await this.journal.updateMeasurementSystem(system);
        } catch (error: unknown) {
          control.setValue(this.journal.measurementSystem);
          new Notice(`Could not save the measurement system. ${errorMessage(error)}`);
        } finally {
          control.setDisabled(false);
        }
      });
    });
  }

  private addWorkoutButtonControl(setting: Setting): void {
    setting.addToggle(control => {
      control.setValue(this.journal.showWorkoutOnNewTab).onChange(async enabled => {
        control.setDisabled(true);
        try {
          await this.journal.updateShowWorkoutOnNewTab(enabled);
        } catch (error: unknown) {
          control.setValue(this.journal.showWorkoutOnNewTab);
          new Notice(`Could not save the workout button setting. ${errorMessage(error)}`);
        } finally {
          control.setDisabled(false);
        }
      });
    });
  }

  private addRestTimerControl(setting: Setting): void {
    setting.addToggle(control => {
      control.setValue(this.journal.restTimerEnabled).onChange(async enabled => {
        control.setDisabled(true);
        try {
          await this.journal.updateRestTimerEnabled(enabled);
        } catch (error: unknown) {
          control.setValue(this.journal.restTimerEnabled);
          new Notice(`Could not save the rest timer setting. ${errorMessage(error)}`);
        } finally {
          control.setDisabled(false);
        }
      });
    });
  }
}
