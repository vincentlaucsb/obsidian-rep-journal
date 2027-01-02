import { Context, keepLast, type Revision, type Candidate } from '@revision-history/zip';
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
  current?: boolean;
  restored?: boolean;
}
export type HistoryRequest = (input: Record<string, unknown>) => Promise<HistoryView>;

const monthName = /^\d{4}-(?:0[1-9]|1[012])$/;
const sourceNames: Candidate[] = ['live', 'backup', 'staged', 'previous'];
export class MonthHistory {
  private readonly history: Context;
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
    this.history = new Context({
      filesystem: host,
      retention: keepLast(30),
      trackRenames: false
    });
  }

  // Copy only a verified legacy image into an empty location. Never remove
  // an older journal or treat a staged image as a committed generation.
  private async prepare(path: string) {
    const month = path.slice(-11, -4);
    if (!monthName.test(month) || path !== monthPath(this.root, month)) throw new Error('Expected a workout month.');
    const old = this.root + '/.history/Workouts/' + month + '.zip';
    const legacy = await this.host.files(this.root + '/.history/Workouts');
    if (!legacy.some(file => file === month + '.zip' || file.startsWith(month + '.zip.'))) return;
    if ((await this.history.inspect(path)).length) return;
    if (!legacy.includes(month + '.zip') || legacy.includes(month + '.zip.next') || legacy.includes(month + '.zip.old'))
      throw new Error('Review interrupted history in ' + old + ' before saving.');
    await this.history.importArchive(path, old, true);
  }

  private report(message: string) {
    if (this.warning !== message) this.notify(message);
    this.warning = message;
  }

  async write(path: string, update: Parameters<MonthWriter>[1], plain: MonthWriter): Promise<string> {
    if (!await this.enabled()) return plain(path, update);
    await this.prepare(path);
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
            await this.prepare(path);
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
      const current = await this.host.files(this.root + '/Workouts/.history');
      const legacy = await this.host.files(this.root + '/.history/Workouts');
      const archives = [...current, ...legacy.map(name => name.replace('.zip', '.csv.zip'))];
      const keys = [...new Set([...disk, ...archives.filter(f => /\.zip(?:\.bak|\.next|\.old)?$/.test(f)).map(f => f.slice(0, 7))])];
      return { warning: this.warning, enabled: await this.enabled(), months: keys.filter(k => monthName.test(k)).sort().reverse()
        .map(month => ({ month, missing: !disk.includes(month), covered: archives.includes(month + '.csv.zip') })) };
    }
    if (action === 'restore' && input.confirmed === true && typeof ticket === 'string') {
      const restore = this.previews.get(ticket);
      if (!restore) throw new Error('Preview this version again.');
      this.previews.delete(ticket);
      return restore();
    }
    if (typeof month !== 'string' || !monthName.test(month)) throw new Error('Choose a month.');
    const path = monthPath(this.root, month);
    await this.prepare(path);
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
      const disk = await this.host.read(path);
      const current = disk?.length === preview.data.length && disk.every((byte, i) => byte === preview.data[i]);
      return { files, ticket: key, missing: preview.missing, current };
    } catch (error) { return { warning: 'Raw export only. ' + errorMessage(error) }; }
  }
}
