import { HistoryContext, ZipStorage, keepLast, type Revision, type Candidate } from '../vendor/history-cpp/index.mjs';
import { errorMessage, isRecord, makeId, type WorkoutFile } from './model.ts';
import { monthPath, parsePartition, type MonthWriter } from './repo/partitions.ts';
import { csvEngine } from './quail.ts';
import type { MonthHost } from './month-host.ts';

export interface HistoryView {
  enabled?: boolean;
  warning?: string;
  months?: { month: string; missing: boolean; covered: boolean }[];
  sources?: { source: Candidate; valid: boolean; size: number }[];
  rows?: Revision[];
  files?: WorkoutFile[];
  ticket?: string;
  raw?: number[];
  missing?: boolean;
  restored?: boolean;
}
export type HistoryRequest = (input: Record<string, unknown>) => Promise<HistoryView>;

const monthName = /^\d{4}-(?:0[1-9]|1[012])$/;
const sourceNames: Candidate[] = ['live', 'backup', 'staged', 'previous'];
export class MonthHistory {
  private readonly history: HistoryContext;
  private readonly host: MonthHost;
  private readonly root: string;
  private readonly enabled: () => Promise<boolean>;
  private readonly configure: (enabled: boolean) => Promise<void>;
  private readonly notify: (warning: string) => void;
  private readonly previews = new Map<string, () => Promise<HistoryView>>();
  private warning?: string;
  get historyWarning() { return this.warning; }
  private readonly wait: (delay: number) => Promise<void>;
  private generation = 0;
  private cancelled = 0;
  private stopped = false;
  private scanning = false;

  constructor(root: string, host: MonthHost, enabled: () => Promise<boolean>,
    configure: (enabled: boolean) => Promise<void>, notify: (warning: string) => void, wait: (delay: number) => Promise<void>) {
    this.wait = wait;
    this.root = root;
    this.host = host;
    this.enabled = enabled;
    this.configure = configure;
    this.notify = notify;
    this.history = new HistoryContext({ filesystem: host, storage: new ZipStorage(root), retention: keepLast(30), trackRenames: false });
  }

  private report(message: string) {
    if (this.warning !== message) this.notify(message);
    this.warning = message;
  }

  async write(path: string, update: Parameters<MonthWriter>[1], plain: MonthWriter): Promise<string> {
    if (!await this.enabled()) return plain(path, update);
    let text = '';
    const result = await this.history.update(path, before => {
      text = update(before);
      return text;
    }, { protectMissing: true });
    if (result.attention) this.report(result.attention);
    return text;
  }

  observe() {
    if (this.stopped) return;
    const generation = ++this.generation;
    void this.wait(350).then(() => {
      if (generation !== this.generation || this.stopped) return;
      if (this.scanning) this.observe();
      else return this.scan();
    }).catch(error => this.report(errorMessage(error)));
  }

  cancelObservation() {
    this.cancelled = ++this.generation;
  }

  async scan() {
    const started = this.generation;
    if (this.scanning || this.stopped || !await this.enabled()) return;
    this.scanning = true;
    try {
      const dir = this.root + '/Workouts';
      for (const file of await this.host.files(dir)) {
        if (!file.endsWith('.csv') || !monthName.test(file.slice(0, -4))) continue;
        if (this.stopped || started < this.cancelled || !await this.enabled()) break;
        const path = dir + '/' + file;
        try {
          const first = await this.host.read(path);
          if (!first) continue;
          await this.wait(80);
          if (this.stopped || started < this.cancelled || !await this.enabled()) break;
          const second = await this.host.read(path);
          if (second && first.length === second.length && first.every((b,i) => b === second[i])) {
            await this.history.open(path);
          }
        } catch (error) {
          if (started >= this.cancelled && !this.stopped) this.report('File history unavailable for ' + file + '. ' + errorMessage(error));
        }
      }
    } finally { this.scanning = false; }
  }

  async dispose() {
    this.stopped = true;
    this.generation++;
    await this.history.dispose();
  }

  async fileHistory(input: unknown): Promise<HistoryView> {
    if (!isRecord(input)) throw new Error('Invalid history request.');
    const { action, month, id, source, ticket } = input;
    if (action === 'configure' && typeof input.enabled === 'boolean') {
      await this.configure(input.enabled);
      if (input.enabled) this.observe();
      return { enabled: input.enabled };
    }
    if (action === 'months') {
      const disk = (await this.host.files(this.root + '/Workouts')).filter(f => f.endsWith('.csv')).map(f => f.slice(0, -4));
      const archives = await this.host.files(this.root + '/.history/Workouts');
      const keys = [...new Set([...disk, ...archives.filter(f => /\.zip(?:\.bak|\.next|\.old)?$/.test(f)).map(f => f.slice(0, 7))])];
      return { warning: this.warning, enabled: await this.enabled(), months: keys.filter(k => monthName.test(k)).sort().reverse()
        .map(month => ({ month, missing: !disk.includes(month), covered: archives.includes(month + '.zip') })) };
    }
    if (action === 'restore' && input.confirmed === true && typeof ticket === 'string') {
      const restore = this.previews.get(ticket);
      if (!restore) throw new Error('Preview this version again.');
      this.previews.delete(ticket);
      return restore();
    }
    if (typeof month !== 'string' || !monthName.test(month)) throw new Error('Choose a month.');
    const path = monthPath(this.root, month);
    if (action === 'sources') return { sources: await this.history.inspect(path) };
    const selected = sourceNames.find(name => source === name);
    if (!selected) throw new Error('Choose a history source.');
    if (action === 'recover' && input.confirmed === true) {
      await this.history.recover(path, selected, true);
      this.warning = undefined;
      return {};
    }
    if (action === 'list') return { rows: await this.history.list(path, selected) };
    if (typeof id !== 'number') throw new Error('Choose a revision.');
    if (action === 'export') return { raw: Array.from(await this.history.read(path, id, selected)) };
    if (action !== 'preview') throw new Error('Unknown history request.');
    const preview = await this.history.preview(path, id, selected);
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(preview.data);
      const files = parsePartition(await csvEngine(), this.root, path, text);
      if (selected !== 'live') return { files };
      const key = makeId();
      if (this.previews.size >= 8) this.previews.delete(this.previews.keys().next().value!);
      this.previews.set(key, async () => {
        const outcome = await preview.restore(true);
        if (outcome.attention) this.report(outcome.attention);
        return { restored: outcome.saved, warning: outcome.attention };
      });
      return { files, ticket: key, missing: preview.missing };
    } catch (error) { return { warning: 'Raw export only. ' + errorMessage(error) }; }
  }
}
