import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { generate } from '../scripts/bench/generate.ts';
import { readImportVault } from '../scripts/import-vault.ts';
import { migrate, type Stage } from '../scripts/migrate.ts';
import { compareWorkouts } from '../src/model.ts';

const folder = 'Training/Journal';
const source = folder + '/Workouts/';
const backup = folder + '/Workouts-legacy-v1/';

async function fixture(t: TestContext, count = 150) {
  const root = await mkdtemp(join(tmpdir(), 'rep-journal-migrate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, '.rep-journal.json'), JSON.stringify({ journalFolder: folder }));
  const files = count ? generate(count).workouts : [];
  const originals = new Map<string, string>();
  for (const [i, file] of files.entries()) {
    const { workout } = file;
    workout.date = ['2023-12-31', '2024-01-01', '2024-02-29'][i % 3];
    const key = (i % 2 ? workout.date.slice(0, 4) + '/' : '') + i + '.json';
    file.path = source + key;
    const json = JSON.stringify(workout, null, 2) + '\r\n';
    originals.set(key, json);
    await mkdir(join(root, file.path, '..'), { recursive: true });
    await writeFile(join(root, file.path), json);
  }
  const expected = files.sort((a, b) => compareWorkouts(a.workout, b.workout));
  async function verify() {
    const loaded = await readImportVault(root);
    assert.deepEqual(loaded.issues, []);
    assert.deepEqual(loaded.data.workouts, expected);
    for (const [key, bytes] of originals) {
      assert.equal(await readFile(join(root, backup, key), 'utf8'), bytes);
      await assert.rejects(readFile(join(root, source, key)), { code: 'ENOENT' });
    }
  }
  return { root, expected, verify, originals };
}

void test('CLI preview is read only, apply retains exact JSON, retry leaves later CSV edits intact', async t => {
  const { root, verify } = await fixture(t, 1000);
  const cli = async (...args: string[]) => (await promisify(execFile)(process.execPath,
    ['scripts/migrate.ts', '--vault', root, ...args])).stdout;
  const before = await readdir(root, { recursive: true });
  assert.match(await cli(), /"apply": false/);
  assert.deepEqual(await readdir(root, { recursive: true }), before);
  assert.match(await cli('--apply'), /"status": "migrate"/);
  await verify();
  const path = join(root, source, '2023-12.csv');
  const edited = (await readFile(path, 'utf8')).replace('steady', 'edited');
  assert.ok(edited.includes('edited'));
  await writeFile(path, edited);
  assert.match(await cli('--apply'), /"status": "current"/);
  assert.equal(await readFile(path, 'utf8'), edited);
});

void test('an empty vault can explicitly opt into CSV without creating a workout', async t => {
  const { root, verify } = await fixture(t, 0);
  assert.equal((await migrate(root)).partitions, 0);
  assert.equal((await migrate(root, true)).workouts, 0);
  await verify();
  assert.equal((await migrate(root, true)).status, 'current');
});

const stages: Stage[] = ['discover', 'read', 'generate', 'write', 'verify', 'beforeCommit', 'committed', 'backup', 'archived'];
for (const stage of stages) {
  void test('migration resumes after interruption at ' + stage, async t => {
    const { root, verify, originals } = await fixture(t);
    let pending = stage === 'write' || stage === 'read' || stage === 'verify' ? 2 : 1;
    await assert.rejects(migrate(root, true, event => {
      if (event === stage && --pending === 0) throw new Error('simulated interruption');
    }), /simulated interruption/);
    for (const [key, json] of originals) {
      const bytes = await readFile(join(root, source, key), 'utf8').catch(() => readFile(join(root, backup, key), 'utf8'));
      assert.equal(bytes, json);
    }
    await migrate(root, true);
    await verify();
  });
}

void test('conflicting legacy IDs and unknown fields stop before publication', async t => {
  const { root, originals } = await fixture(t);
  const path = join(root, source, '2024/1.json');
  const a = JSON.parse(originals.get('0.json')!) as { id: string; sets: { id: string }[] };
  const b = JSON.parse(originals.get('2024/1.json')!) as typeof a;
  await writeFile(path, JSON.stringify({ ...b, id: a.id }));
  await assert.rejects(migrate(root, true), /Duplicate workout/);
  b.sets[0].id = a.sets[0].id;
  await writeFile(path, JSON.stringify(b));
  await assert.rejects(migrate(root, true), /Duplicate set/);
  await writeFile(path, JSON.stringify({ ...b, future: 0 }));
  await assert.rejects(migrate(root, true), /future/);
  await writeFile(path, '{');
  await assert.rejects(migrate(root, true), /1\.json/);
  assert.deepEqual((await readdir(join(root, source))).filter(x => !x.endsWith('.json') && !/^\d{4}$/.test(x)), []);
});

void test('a CSV change that preserves row counts fails semantic verification and retry', async t => {
  const { root } = await fixture(t);
  await assert.rejects(migrate(root, true, async (event, path) => {
    if (event === 'verify' && path.endsWith('2023-12.csv')) {
      const file = join(root, path);
      await writeFile(file, (await readFile(file, 'utf8')).replace('steady', 'edited'));
    }
  }), /differ/);
  await assert.rejects(migrate(root, true), /differ/);
  await assert.rejects(readFile(join(root, source, 'format.rj')), { code: 'ENOENT' });
});

for (const stage of ['beforeCommit', 'backup']) {
  void test('a same-length external edit survives a race at ' + stage, async t => {
    const { root, originals } = await fixture(t);
    const path = join(root, source, '0.json');
    const changed = originals.get('0.json')!.replace('steady', 'edited');
    await assert.rejects(migrate(root, true, async event => {
      if (event === stage) await writeFile(path, changed);
    }), /Source changed/);
    assert.equal(await readFile(path, 'utf8'), changed);
    await assert.rejects(migrate(root, true), /differ/);
    assert.equal(await readFile(path, 'utf8'), changed);
  });
}

for (const stage of ['committed', 'archived']) {
  void test('a CSV edit after ' + stage + ' is reported and the originals remain recoverable', async t => {
    const { root, originals } = await fixture(t);
    const path = join(root, source, '2023-12.csv');
    let changed = false;
    await assert.rejects(migrate(root, true, async event => {
      if (event === stage && !changed) {
        await writeFile(path, (await readFile(path, 'utf8')).replace('steady', 'edited'));
        changed = true;
      }
    }), /CSV changed/);
    for (const [key, bytes] of originals) {
      assert.equal(await readFile(join(root, stage === 'committed' ? source : backup, key), 'utf8'), bytes);
    }
  });
}
