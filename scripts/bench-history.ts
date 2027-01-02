// node scripts/bench-history.ts [off]
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { desktopHistory, desktopMonthWriter } from './import-vault.ts';
import { createWorkout, makeId } from '../src/model.ts';
import { editSession, updateMonth } from '../src/repo/partitions.ts';
import { serializeWorkoutCsv } from '../src/workout-csv.ts';

const enabled = process.argv[2] !== 'off';
const root = await fs.mkdtemp(join(tmpdir(), 'rj-bench-'));
const folder = 'Rep Journal';
const month = '2027-01';
const date = month + '-05';
const dir = join(root, folder, 'Workouts');
const file = join(dir, month + '.csv');
const archive = join(root, folder, 'Workouts/.history/', month + '.csv.zip');
const workout = createWorkout(date);
const exerciseId = makeId();
for (let i = 0; i < 485; i++) workout.sets.push({ id: makeId(), exerciseId, exerciseName: 'Bench press',
  load: { mode: 'weight', value: 185, unit: 'lb' }, reps: 5, warmup: false });
const csv = await serializeWorkoutCsv([{ path: date + '.json', workout }]);
await fs.mkdir(dir, { recursive: true });
await fs.writeFile(file, csv);
await fs.writeFile(join(root, '.rep-journal.json'), JSON.stringify({ fileHistory: enabled }));
const writer = desktopMonthWriter(root);
const history = desktopHistory(root, folder);
const times: number[] = [];
let bodies = 0, metadata = 0, staged = 0;
const size = async (path: string) => (await fs.stat(path).catch(() => undefined))?.size ?? 0;
const { readFile, lstat, link, rename } = fs;
fs.readFile = new Proxy(readFile, { apply(target, receiver, args: Parameters<typeof readFile>) { bodies++; return Reflect.apply(target, receiver, args); } });
fs.lstat = new Proxy(lstat, { apply(target, receiver, args: Parameters<typeof lstat>) { metadata++; return Reflect.apply(target, receiver, args); } });
fs.link = async (a,b) => {
  await link(a,b);
  if (String(b).endsWith('.next')) staged = Math.max(staged, await size(archive) + await size(archive + '.bak') + await size(archive + '.next'));
};
fs.rename = async (a,b) => {
  if (String(b) === archive) staged = Math.max(staged, await size(archive) + await size(archive + '.bak') +
    await size(archive + '.next') + await size(String(a)));
  return rename(a,b);
};
syncBuiltinESMExports();
for (let i = 0; i < 31; i++) {
  const start = performance.now();
  await updateMonth(folder, date, writer, files => {
    const original = files[0].workout.sets[0];
    return editSession(files, files[0], { kind: 'edit', original, set: { ...original, reps: 6 + i } });
  });
  times.push(performance.now() - start);
}
Object.assign(fs, { readFile, lstat, link, rename });
syncBuiltinESMExports();
const data = { enabled, root, bytes: await size(file), first: times[0], median: times.slice(1,28).sort((a,b) => a-b)[13],
  rollover: times[29], live: await size(archive), backup: await size(archive + '.bak'), peakArchiveBytes: staged, bodies, metadata };
if (enabled) {
  const source = 'live';
  const rows = (await history.fileHistory({ action: 'list', source, month })).rows!;
  assert.equal(rows.length, 30);
  const start = performance.now();
  const preview = await history.fileHistory({ action: 'preview', source, month, id: rows[0].id });
  const shown = performance.now();
  assert.ok(preview.ticket);
  const result = await history.fileHistory({ action: 'restore', ticket: preview.ticket, confirmed: true });
  const finished = performance.now();
  assert.equal(result.warning, undefined);
  assert.equal(result.restored, true);
  assert.equal((await history.fileHistory({ action: 'list', source, month })).rows?.length, 30);
  Object.assign(data, { readAndParse: shown - start, restore: finished - shown });
}
process.stdout.write(JSON.stringify({ ...data, maxRSSKiB: process.resourceUsage().maxRSS }) + '\n');
await history.dispose();
