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
import { demoAdapter, ledger } from '../site/vault.ts';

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
