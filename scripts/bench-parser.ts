import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import Papa from 'papaparse';
import { createCSV } from 'quail-csv';
import { parseWorkout, type WorkoutFile } from '../src/model.ts';
import { parseWorkoutCsvSync, serializeWorkoutCsvSync, workoutRows, workoutsFromRows } from '../src/workout-csv.ts';
import { generate } from './bench/generate.ts';

declare const gc: () => void;
const count = Number(process.argv[2] ?? 100000);
const runs = Number(process.argv[3] ?? 7);
assert(Number.isSafeInteger(runs) && runs >= 1);
const round = (value: number) => Number(value.toFixed(3));
const start = performance.now();
const csv = await createCSV();
const initMs = round(performance.now() - start);
const files = generate(count).workouts;
for (const file of files) file.path = file.path.replace('Rep Journal/Workouts/', '');
const json = files.map(({ workout }) => JSON.stringify(workout, null, 2) + '\n');
const bytes = (values: string[]) => values.reduce((sum, value) => sum + Buffer.byteLength(value), 0);
const papaRows = (text: string) => {
  const result = Papa.parse<string[]>(text, { delimiter: ',', newline: '\n', skipEmptyLines: true });
  if (result.errors.length) throw new Error(result.errors[0].message);
  return result.data;
};

async function measure(job: () => unknown) {
  // One priming pass, then include naturally occurring collections inside the timed sequence.
  await job();
  gc();
  const memory = process.memoryUsage();
  const timings: number[] = [];
  for (let i = 0; i < runs; i++) {
    const then = performance.now();
    await job();
    timings.push(performance.now() - then);
  }
  gc();
  const retained = process.memoryUsage();
  timings.sort((a, b) => a - b);
  return {
    median: round(timings[Math.ceil(runs / 2) - 1]), p95: round(timings[Math.ceil(runs * 0.95) - 1]),
    heapDelta: retained.heapUsed - memory.heapUsed, externalDelta: retained.external - memory.external,
  };
}

const legacy = {
  bytes: bytes(json), files: files.length,
  parse: await measure(() => json.map(text => JSON.parse(text) as unknown)),
  serialize: await measure(() => files.map(({ workout }) => JSON.stringify(workout, null, 2) + '\n')),
  ingest: await measure(() => json.map((text, i) => ({ path: files[i].path, workout: parseWorkout(text) }))),
};

async function partition(key: (file: WorkoutFile) => string) {
  const groups = new Map<string, WorkoutFile[]>();
  for (const file of files) {
    const name = key(file);
    const group = groups.get(name) ?? [];
    group.push(file);
    groups.set(name, group);
  }
  const chunks = [...groups.values()];
  const texts = chunks.map(group => serializeWorkoutCsvSync(csv, group));
  const binary = texts.map(text => Buffer.from(text));
  const arrays = texts.map(text => csv.parse(text));
  for (let i = 0; i < texts.length; i++) {
    assert.deepEqual(workoutsFromRows(papaRows(texts[i])), chunks[i]);
    assert.deepEqual(parseWorkoutCsvSync(csv, binary[i]), chunks[i]);
  }
  return {
    files: texts.length, bytes: bytes(texts), maxWrite: Math.max(...binary.map(b => b.length)),
    quailString: await measure(() => texts.map(text => csv.parse(text))),
    quailBinary: await measure(() => binary.map(data => csv.parse(data))),
    quailRecord: await measure(() => texts.map(text => csv.parse(text, { header: true }))),
    papaString: await measure(() => texts.map(papaRows)),
    conversion: await measure(() => arrays.map(workoutsFromRows)),
    quailIngest: await measure(() => texts.map(text => parseWorkoutCsvSync(csv, text))),
    papaIngest: await measure(() => texts.map(text => workoutsFromRows(papaRows(text)))),
    quailWrite: await measure(() => chunks.map(group => serializeWorkoutCsvSync(csv, group))),
    papaWrite: await measure(() => chunks.map(group => Papa.unparse(workoutRows(group), { newline: '\n' }) + '\n')),
  };
}

async function workerTrial(group: WorkoutFile[]) {
  const text = serializeWorkoutCsvSync(csv, group);
  const blob = new Blob([text]);
  const serial = await measure(() => csv.parse(blob, { workers: 1 }));
  const then = performance.now();
  const rows = await csv.parse(blob, { workers: 2 });
  const coldMs = round(performance.now() - then);
  assert.deepEqual(workoutsFromRows(rows), group);
  const warm = await measure(() => csv.parse(blob, { workers: 2 }));
  csv.dispose();
  return { bytes: blob.size, serial, coldMs, warm };
}

const month = (file: WorkoutFile) => file.workout.date.slice(0, 7);
const year = (file: WorkoutFile) => file.workout.date.slice(0, 4);
const output = {
  node: process.version, cpu: cpus()[0].model, count, runs, initMs, legacy,
  session: await partition(file => file.path),
  month: await partition(month),
  quarter: await partition(file => year(file) + Math.ceil(Number(month(file).slice(5)) / 3)),
  year: await partition(year),
  all: await partition(() => ''),
  workers: {
    month: await workerTrial(files.filter(file => month(file) === month(files[0]))),
    all: await workerTrial(files),
  },
  peakRssKiB: process.resourceUsage().maxRSS,
};
process.stdout.write(JSON.stringify(output, null, 2) + '\n');
