import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance, PerformanceObserver } from 'node:perf_hooks';
import process from 'node:process';
import { setImmediate } from 'node:timers/promises';
import { writeHeapSnapshot } from 'node:v8';
import { exerciseProgress } from '../../src/journal-workflow.ts';
import { exerciseFrontmatter, type WorkoutFile } from '../../src/model.ts';
import { createObsidianJournalAdapter } from '../../src/obsidian-journal-adapter.ts';
import { toCsv } from '../../src/exports.ts';
import { LedgerRecordCache } from '../../src/repo/record-cache.ts';
import { MemoryVault } from '../../tests/fixtures/obsidian.ts';
import { generate } from './generate.ts';

declare const gc: () => void;

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'obsidian') return { url: new URL('../../tests/fixtures/obsidian.ts', import.meta.url).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { LedgerRepository } = await import('../../src/repository.ts');
hooks.deregister();

const [, , suite = 'all', sizes = '1000,10000,50000,100000', runs = suite === 'memory' ? '1' : '7', skew] = process.argv;
const repetitions = Number(runs);
if (suite === 'memory') assert.equal(repetitions, 1, 'Run each heap profile in a separate process.');
assert(['all', 'analytics', 'storage', 'disk', 'memory'].includes(suite) && Number.isSafeInteger(repetitions) && repetitions > 0);
const counters = () => ({ reads: 0, metadata: 0, readBytes: 0, writtenBytes: 0, exportBytes: 0 });
type Sample = ReturnType<typeof counters> & { ms: number };
const round = (value: number) => Number(value.toFixed(3));
function summarize(samples: Sample[]) {
  const ordered = samples.map(sample => sample.ms).sort((a, b) => a - b);
  const median = ordered[Math.ceil(ordered.length / 2) - 1];
  const { ms: _, ...io } = samples.find(s => s.ms === median)!;
  return { median: round(median), p95: round(ordered[Math.ceil(0.95 * ordered.length) - 1]), ...io };
}

async function diskIngest(files: Map<string, string>, count: number) {
  const { readImportVault } = await import('../import-vault.ts');
  const root = await mkdtemp(join(tmpdir(), 'rep-bench-'));
  try {
    for (const folder of new Set([...files.keys()].map(path => dirname(join(root, path))))) {
      await mkdir(folder, { recursive: true });
    }
    const entries = [...files];
    for (let i = 0; i < entries.length; i += 24) {
      await Promise.all(entries.slice(i, i + 24).map(([path, text]) => writeFile(join(root, path), text)));
    }
    const cold: number[] = [];
    const warm: number[] = [];
    for (let i = 0; i < repetitions; i++) {
      const cache = new LedgerRecordCache();
      for (const times of [cold, warm]) {
        const start = performance.now();
        const { data } = await readImportVault(root, 'Rep Journal', undefined, cache);
        times.push(performance.now() - start);
        assert.deepEqual(data.issues, []);
        assert.equal(data.workouts.reduce((n, file) => n + file.workout.sets.length, 0), count);
      }
    }
    function stats(times: number[]) {
      times.sort((a, b) => a - b);
      return { median: round(times[Math.ceil(repetitions / 2) - 1]), p95: round(times[Math.ceil(repetitions * 0.95) - 1]) };
    }
    return { cold: stats(cold), warm: stats(warm) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// Finish the generator and monthly grouping in a separate frame. V8 can keep
// block locals alive on an async stack even after they leave lexical scope.
async function fixture(count: number) {
  const data = generate(count, skew === 'dominant');
  const vault = new MemoryVault();
  const files = new Map<string, string>();
  for (const exercise of data.exercises) files.set(exercise.path, '---\n' + JSON.stringify(exerciseFrontmatter(exercise), null, 2) + '\n---\n');
  if (existsSync(new URL('../../src/repo/partitions.ts', import.meta.url))) {
    const { formatPath, monthPath } = await import('../../src/repo/partitions.ts');
    const { serializeWorkoutCsv } = await import('../../src/workout-csv.ts');
    const months = new Map<string, WorkoutFile[]>();
    for (const { workout, path } of data.workouts) {
      const month = workout.date.slice(0, 7);
      const records = months.get(month) ?? [];
      records.push({ workout, path: path.slice('Rep Journal/Workouts/'.length) });
      months.set(month, records);
    }
    for (const [month, records] of months) files.set(monthPath('Rep Journal', month), await serializeWorkoutCsv(records));
    files.set(formatPath('Rep Journal'), JSON.stringify({ version: 1, months: [...months.keys()] }) + '\n');
  } else {
    for (const { workout, path } of data.workouts) files.set(path, JSON.stringify(workout, null, 2) + '\n');
  }
  let workoutBytes = 0;
  let journalBytes = 0;
  for (const [path, text] of files) {
    let folder = '';
    for (const part of path.split('/').slice(0, -1)) {
      folder = folder ? folder + '/' + part : part;
      if (!vault.getFolderByPath(folder)) await vault.createFolder(folder);
    }
    await vault.create(path, text);
    if (path.includes('/Workouts/')) workoutBytes += Buffer.byteLength(text);
    journalBytes += Buffer.byteLength(text);
  }
  const storage = { workoutBytes, workoutFiles: files.size - data.exercises.length, journalBytes,
    withExport: journalBytes + Buffer.byteLength(toCsv(data)) };
  const disk = suite === 'disk' ? await diskIngest(files, count) : undefined;
  return { vault, storage, disk, ids: data.exercises.map(e => e.id), generated: suite === 'analytics' ? data : undefined };
}

async function checkpoint(stage: string, count: number) {
  await setImmediate();
  gc();
  await setImmediate();
  gc();
  const { heapUsed, external, arrayBuffers, rss } = process.memoryUsage();
  if (process.env.SNAPSHOT === stage) writeHeapSnapshot('journal-' + count + '-' + stage + '.heapsnapshot');
  return { heapUsed, external, arrayBuffers, rss };
}

async function profile(count: number) {
  const { vault, ids } = await fixture(count);
  const fixtureOnly = await checkpoint('fixture', count);
  const adapter = createObsidianJournalAdapter(vault, new LedgerRepository(vault, 'Rep Journal', vault.diskStat), {
    vaultKey: 'profile', weightUnit: () => 'lb', statFile: vault.diskStat,
    reportExportError: error => assert.fail(String(error)), openExerciseNote: () => undefined,
  });
  const data = await adapter.loadJournal();
  assert.deepEqual(data.issues, []);
  assert.equal(data.workouts.reduce((n, file) => n + file.workout.sets.length, 0), count);
  const loaded = await checkpoint('loaded', count);
  const module = existsSync(new URL('../../src/progress-index.ts', import.meta.url))
    ? await import('../../src/progress-index.ts') : undefined;
  const index = module && new module.ProgressIndex(data);
  const indexed = await checkpoint('indexed', count);
  const report = (id: string) => index ? index.report(id, 'lb') : exerciseProgress(data, id, 'lb');
  report(ids[0]);
  report(ids[1]);
  const two = await checkpoint('two', count);
  for (const id of ids) report(id);
  const browsed = await checkpoint('browsed', count);
  // Use both owners after the final GC so neither can be elided.
  assert.equal(report(ids[0]).selected?.id, ids[0]);
  assert.deepEqual((await adapter.loadJournal()).issues, []);
  return { fixtureOnly, loaded, indexed, two, browsed };
}

async function verifyExport(vault: MemoryVault) {
  const fresh = await new LedgerRepository(vault).read({ fresh: true });
  assert.equal(await vault.adapter.read('Rep Journal/Exports/rep-journal.csv'), toCsv(fresh));
}

async function bench(count: number) {
  if (suite === 'memory') {
    const stages = await profile(count);
    return { count, ...stages, released: await checkpoint('released', count) };
  }
  const { vault, storage, ids, generated, disk: timings } = await fixture(count);
  if (timings) return { count, storage, disk: timings };
  // Storage runs replace this empty placeholder with the first timed load.
  let data = generated ?? { exercises: [], workouts: [], issues: [] };
  let io = counters();
  const disk = vault.adapter;
  const { exists, read, write, process: change, stat } = disk;
  disk.exists = path => { io.metadata++; return exists(path); };
  disk.stat = path => { io.metadata++; return stat(path); };
  // Avoid MemoryVault's O(directories * files) emulation cost.
  disk.list = async path => {
    io.metadata++;
    const children = vault.getFolderByPath(path)!.children;
    return { files: children.filter(c => 'stat' in c).map(c => c.path), folders: children.filter(c => 'children' in c).map(c => c.path) };
  };
  function recordRead(text: string) {
    io.reads++;
    io.readBytes += Buffer.byteLength(text);
    return text;
  }
  function recordWrite(path: string, text: string) {
    if (path.includes('/Exports/')) io.exportBytes += Buffer.byteLength(text);
    else io.writtenBytes += Buffer.byteLength(text);
    return text;
  }
  disk.read = async path => recordRead(await read(path));
  disk.process = (path, transform) => change(path, text => recordWrite(path, transform(recordRead(text))));
  disk.write = (path, text) => write(path, recordWrite(path, text));
  const create = vault.create.bind(vault);
  vault.create = (path, text) => create(path, recordWrite(path, text));
  const statFile = (path: string) => { io.metadata++; return vault.diskStat(path); };
  let pending = Promise.resolve();
  function connect() {
    const repo = new LedgerRepository(vault, 'Rep Journal', statFile);
    const refresh = repo.refreshAutomaticCsv.bind(repo);
    repo.refreshAutomaticCsv = source => pending = refresh(source);
    return createObsidianJournalAdapter(vault, repo, {
      vaultKey: 'bench', weightUnit: () => 'lb', statFile, deferHistoryRead: () => setImmediate(),
      reportExportError: error => assert.fail(String(error)), openExerciseNote: () => undefined,
    });
  }
  const samples: Record<string, Sample[]> = {};
  async function time<T>(name: string, fn: () => T | Promise<T>) {
    io = counters();
    const start = performance.now();
    const result = await fn();
    (samples[name] ??= []).push({ ms: performance.now() - start, ...io });
    return result;
  }
  const heap = () => { gc(); return process.memoryUsage().heapUsed; };
  const collections = { count: 0, ms: 0 };
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) { collections.count++; collections.ms += entry.duration; }
  });
  const startHeap = heap();
  observer.observe({ entryTypes: ['gc'] });
  if (suite !== 'analytics') {
    let adapter = connect();
    for (let i = 0; i < repetitions; i++) {
      adapter = connect();
      data = await time('ingest', () => adapter.loadJournal());
      assert.deepEqual(data.issues, []);
      assert.equal(data.workouts.reduce((n, file) => n + file.workout.sets.length, 0), count);
    }
    for (let i = 0; i < repetitions; i++) await time('reload', () => adapter.loadJournal());
    for (let i = 0; i < repetitions; i++) await time('readProgress', () => adapter.readProgress(ids[i % 2]));
    const exercise = data.exercises.find(e => e.id === ids[0])!;
    await write(exercise.path, (await read(exercise.path)).replace('Bench Press', 'Bench Press (new)'));
    adapter.recordChanged(exercise.path);
    const edited = await time('externalEdit', () => adapter.loadJournal());
    assert.equal(edited.exercises.find(e => e.id === ids[0])?.name, 'Bench Press (new)');
    await write(exercise.path, (await read(exercise.path)).replace('Bench Press (new)', 'Bench Press'));
    adapter.recordChanged(exercise.path);
    await adapter.loadJournal();
    for (let i = 0; i < repetitions; i++) {
      await time('refreshExport', () => adapter.refreshAutomaticCsv());
      const date = '2004-01-01';
      const saved = await time('insert', () => adapter.saveSet({ date, selectedDate: true, workoutId: null,
        dayLog: true, exerciseId: ids[0], setId: '20040101-0000-8000-8000-000000000000', values: { weight: 45, reps: 8 } }, 'lb'));
      await time('afterInsert', () => Promise.all([saved.checkedRecords, pending]));
      const workoutId = saved.workout.id;
      const result = await time('edit', () => adapter.editWorkout({ date, workoutId, change: {
        kind: 'edit', original: saved.workout.sets[0], values: { weight: 50, reps: 9 } } }));
      await time('afterEdit', () => pending);
      await time('delete', () => adapter.editWorkout({ date, workoutId, change: { kind: 'remove', original: result.workout.sets[0] } }));
      await time('afterDelete', () => pending);
    }
    await verifyExport(vault);
  }
  if (suite !== 'storage') {
    // The same harness is also copied to the pre-index revision by the CI comparison.
    let report = (id: string) => exerciseProgress(data, id, 'lb');
    if (existsSync(new URL('../../src/progress-index.ts', import.meta.url))) {
      const { ProgressIndex } = await import('../../src/progress-index.ts');
      const index = await time('buildIndex', () => new ProgressIndex(data));
      report = id => index.report(id, 'lb');
    }
    await time('firstReport', () => report(ids[0]));
    await time('firstSwitch', () => report(ids[1]));
    for (let i = 0; i < repetitions; i++) {
      await time('analytics', () => report(ids[i % 2]));
      await time('exportCpu', () => toCsv(data));
    }
  }
  await setImmediate();
  await setImmediate();
  observer.disconnect();
  return { count, storage, samples: Object.fromEntries(Object.entries(samples).map(([name, list]) => [name, summarize(list)])),
    memory: { startHeap, retainedHeap: heap(), peakRssKiB: process.resourceUsage().maxRSS,
      gcEvents: collections.count, gcMs: round(collections.ms) } };
}

const results = [];
for (const count of sizes.split(',').map(Number)) results.push(await bench(count));
process.stdout.write(JSON.stringify({ suite, repetitions, dominant: skew === 'dominant', node: process.version,
  platform: process.platform, cpu: cpus()[0]?.model, results }, null, 2) + '\n');
