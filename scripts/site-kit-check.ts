import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import process from 'node:process';
import { unzipSync } from 'fflate';
import { csvEngine } from '../src/quail.ts';
import Papa from 'papaparse';

const dir = await mkdtemp(join(tmpdir(), 'journal-kit-'));
try {
  const files = unzipSync(await readFile('dist/authoring/authoring.zip'));
  const expected = ['LICENSE', 'README.md', 'check.mjs', 'manifest.json', 'prompts.json',
    'examples/Press.md', 'examples/Legs.md', 'examples/Carry.md', 'examples/Rotation.md', 'examples/Broken.md', 'examples/workouts.json'];
  assert.deepEqual(Object.keys(files).sort(), expected.sort());
  for (const name of expected) {
    const bytes = Buffer.from(files[name]);
    assert.deepEqual(bytes, await readFile('dist/authoring/' + name));
    if (/^(examples\/|README|manifest)/.test(name)) assert.deepEqual(bytes, await readFile('authoring/' + name));
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), bytes);
  }
  const run = (...args: string[]) => execFileSync(process.execPath, ['check.mjs', ...args], { cwd: dir, encoding: 'utf8' });
  assert.match(run('plan', 'examples/Press.md'), /"superset": true/);
  assert.match(run('plan', 'examples/Legs.md'), /Romanian Deadlift/);
  assert.match(run('note', 'examples/Carry.md'), /"distanceUnit": "m"/);
  const split = run('split', 'examples/Rotation.md', 'examples/Press.md', 'examples/Legs.md');
  assert.match(split, /Plans\/Press.md[\s\S]*Plans\/Legs.md[\s\S]*easy walk/);
  const bad = spawnSync(process.execPath, ['check.mjs', 'plan', 'examples/Broken.md'], { cwd: dir, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Line 4.*Mystery Machine/);
  assert.deepEqual(JSON.parse(run('import', 'examples/workouts.json', 'preview.csv')), { workouts: 1, sets: 2 });
  const source = await readFile(join(dir, 'preview.csv'), 'utf8');
  const parsed = (await csvEngine()).parse(source, { dynamicTyping: false });
  assert.equal(parsed[1][6], 'Développé, "pause"');
  assert.equal(parsed[1][9], '62.125');
  const rows = Papa.parse<Record<string, string>>(source, { header: true, skipEmptyLines: true });
  assert.deepEqual(rows.errors, []);
  assert.equal(rows.data[0].exercise_name, 'Développé, "pause"');
  assert.equal(rows.data[0].load_value, '62.125');
  assert.equal(rows.data[0].load_unit, 'kg');
  assert.equal(rows.data[1].distance_unit, 'mi');
} finally {
  await rm(dir, { recursive: true, force: true });
}
