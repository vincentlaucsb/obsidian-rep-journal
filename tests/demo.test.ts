import { toCsv } from '../src/exports.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readMonthlyVault } from '../scripts/import-vault.ts';
import { journalFolder } from '../src/journal-paths.ts';
import { exerciseProgress } from '../src/journal-workflow.ts';
import { localDate, makeDaySetId } from '../src/model.ts';
import { seed } from '../site/seed.ts';
import { automaticPath, demoAdapter, ledger } from '../site/vault.ts';

void test('browser saves are readable by the Node vault and produce identical Progress', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'rep-demo-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let saved = await seed();
  const { adapter } = demoAdapter(saved, { enablePopover: async () => undefined }, async next => { saved = next; });
  const exerciseId = (await ledger(saved)).exercises.find(e => e.name === 'Bench Press')!.id;
  const date = localDate();
  await adapter.saveSet({ date, exerciseId, workoutId: null, dayLog: true, setId: makeDaySetId(date), values: { weight: 155, reps: 8 } }, 'lb');
  for (const [path, text] of Object.entries(saved.files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), text);
  }
  const { data } = await readMonthlyVault(directory, journalFolder);
  assert.deepEqual(data, await ledger(saved));
  assert.deepEqual(await adapter.readProgress(exerciseId), exerciseProgress(data, exerciseId, 'lb', 'imperial'));
});

void test('year boundary, unit changes, failed and overlapping writes preserve committed measurements', async () => {
  let saved = await seed(new Date(2027, 0, 2), () => 0.25);
  let fail = true;
  const date = '2027-01-02';
  const { adapter } = demoAdapter(saved, { enablePopover: async () => undefined }, async next => {
    if (fail) throw new Error('out of space');
    saved = next;
  }, () => date);
  const data = await adapter.loadJournal();
  assert.ok(data.workouts.length > 50 && data.workouts.length < 90);
  assert.equal(data.workouts[0].workout.date.slice(0, 7), '2026-10');
  assert.ok((await adapter.loadSplits()).state);
  const exerciseId = data.exercises.find(e => e.name === 'Bench Press')!.id;
  const input = { date, exerciseId, workoutId: null, dayLog: true, setId: makeDaySetId(date), values: { weight: 65.125, reps: 8 } };
  await assert.rejects(adapter.saveSet(input, 'lb'), /space/);
  assert.deepEqual((await adapter.loadJournal()).workouts, data.workouts);
  fail = false;
  await adapter.saveMeasurementSystem!('metric');
  const [result] = await Promise.all([adapter.saveSet(input, 'kg'), adapter.refreshAutomaticCsv()]);
  assert.equal(result.personalRecord, true);
  assert.equal(saved.files[automaticPath], toCsv(await ledger(saved)));
  await adapter.saveMeasurementSystem!('imperial');
  assert.deepEqual((await ledger(saved)).workouts.at(-1)?.workout.sets.at(-1)?.load, { mode: 'weight', value: 65.125, unit: 'kg' });
});
