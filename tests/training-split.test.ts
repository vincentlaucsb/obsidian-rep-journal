import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { stringify } from 'yaml';
import { listStandalonePlans, standaloneSplits } from '../scripts/standalone-vault.ts';
import { exerciseFrontmatter } from '../src/model.ts';
import { PlanPickerRepository } from '../src/repo/plan-repository.ts';
import {
  changeSplit, createSplitNote, currentSplit, parseSplitNote, splitExpectation, splitStatePath, type SplitCommand, type SplitSnapshot,
} from '../src/training-split.ts';

const root = 'Training/Rep Journal';
const path = `${root}/Splits/Full rotation.md`;
const planPaths = ['Upper.md', 'Other/Upper.md', 'Training/Lower.md', 'Rest.md'];
const friday = '2026-11-27';
const saturday = '2026-11-28';
const sunday = '2026-11-29';
const monday = '2026-11-30';
const note = parseSplitNote(path, '# Full rotation\n1. [[Upper.md]]\n2. [[Training/Lower]]\n3. Rest\n4. REST: A walk!\n5. [[Upper.md]]', planPaths);
const advance = (snapshot: SplitSnapshot, command: Omit<Extract<SplitCommand, { action: 'start' | 'skip' }>, 'revision' | 'path' | 'signature'> |
  { action: 'activate' | 'reset' } | { action: 'finish' | 'stop'; attempt: string }, today: string, revision: string): SplitSnapshot => ({
  ...snapshot, state: changeSplit(snapshot, { ...splitExpectation(snapshot, path), ...command }, today, revision),
});

void test('resolves plan links and reports malformed rest items at their original line', () => {
  const draft = createSplitNote(root, { title: 'Upper/Lower', items: [
    { kind: 'plan', path: 'Upper.md' }, { kind: 'rest', note: '  Easy walk!  ' }, { kind: 'plan', path: 'Rest.md' },
  ] }, planPaths);
  assert.equal(draft.path, `${root}/Splits/Upper Lower.md`);
  assert.match(draft.markdown, /1\. \[\[Upper\.md\]\]/);
  const parsed = parseSplitNote(path, [
    '---', 'example: |', '  1. Restorative yoga', '---', '# Rotation', '<!--', '1. Example', '-->',
    '```md', '1. Ignored', '```', '1. [[Upper.md]]', '2. rEsT-optional easy cardio', '3. Rest :  Optional: WALK! ',
    '4. Rest:optional easy cardio', '5. [[Rest]]', '6. [[Training/Lower|Lower A]]', '7. rest',
  ].join('\n'), planPaths);
  assert.deepEqual(parsed, { path, title: 'Rotation', items: [
    { kind: 'plan', plan: { path: 'Upper.md', title: 'Upper' } }, { kind: 'rest', note: 'optional easy cardio' },
    { kind: 'rest', note: 'Optional: WALK!' }, { kind: 'rest', note: 'optional easy cardio' },
    { kind: 'plan', plan: { path: 'Rest.md', title: 'Rest' } },
    { kind: 'plan', plan: { path: 'Training/Lower.md', title: 'Lower A' } }, { kind: 'rest' },
  ] });
  assert.match(parseSplitNote(path, '1. [[Upper]]', planPaths).issue ?? '', /Line 1.*More than one/);
  for (const invalid of ['Restorative yoga', 'Rest -', 'Rest:', '']) {
    assert.match(parseSplitNote(path, `1. [[Rest]]\n2. ${invalid}`, planPaths).issue ?? '', /Line 2:/);
  }
  assert.match(parseSplitNote(path, '1. Rest', planPaths).issue ?? '', /at least one workout plan/);
});

void test('finishing waits until the next local calendar day, then consumes only the rest turns', () => {
  let snapshot: SplitSnapshot = { notes: [note], state: null };
  snapshot = advance(snapshot, { action: 'activate' }, friday, 'revision-one');
  snapshot = advance(snapshot, { action: 'skip', position: 0 }, friday, 'revision-two');
  snapshot = advance(snapshot, { action: 'start', position: 1 }, friday, 'attempt');
  const finishing = { ...splitExpectation(snapshot, path), action: 'finish', attempt: 'attempt' };
  snapshot = { ...snapshot, state: changeSplit(snapshot, finishing, friday, 'completion') };
  assert.throws(() => changeSplit(snapshot, finishing, friday, 'replay'), /changed/);
  assert.deepEqual(currentSplit(snapshot, friday), { kind: 'complete', title: 'Lower', next: 'Upper' });
  assert.deepEqual(currentSplit(snapshot, saturday), { kind: 'rest', position: 2, note: undefined, next: { title: 'Upper', date: monday } });
  assert.deepEqual(currentSplit(snapshot, sunday), { kind: 'rest', position: 3, note: 'A walk!', next: { title: 'Upper', date: monday } });
  for (const date of [monday, '2027-01-01']) {
    assert.deepEqual(currentSplit(snapshot, date), { kind: 'plan', position: 4, plan: { path: 'Upper.md', title: 'Upper' }, attempt: undefined });
  }
  snapshot = advance(snapshot, { action: 'start', position: 4 }, monday, 'restart');
  snapshot = advance(snapshot, { action: 'stop', attempt: 'restart' }, monday, 'stopped');
  assert.equal(snapshot.state?.position, 4);
  assert.equal(snapshot.state?.attempt, undefined);
  snapshot = advance(snapshot, { action: 'start', position: 4 }, monday, 'wrap-start');
  snapshot = advance(snapshot, { action: 'finish', attempt: 'wrap-start' }, monday, 'wrap-finish');
  assert.equal(snapshot.state?.position, 0);
  assert.equal(snapshot.state?.available, '2026-12-01');
});

void test('skips individual positions immediately and rejects a stale command after a definition edit', () => {
  let snapshot = advance({ notes: [note], state: null }, { action: 'activate' }, friday, 'initial');
  snapshot = advance(snapshot, { action: 'skip', position: 0 }, friday, 'first');
  snapshot = advance(snapshot, { action: 'skip', position: 1 }, friday, 'second');
  assert.deepEqual(currentSplit(snapshot, friday), { kind: 'rest', position: 2, note: undefined, next: { title: 'Upper', date: sunday } });
  snapshot = advance(snapshot, { action: 'skip', position: 2 }, friday, 'third');
  assert.deepEqual(currentSplit(snapshot, friday), { kind: 'rest', position: 3, note: 'A walk!', next: { title: 'Upper', date: saturday } });
  const stale = { ...splitExpectation(snapshot, path), action: 'skip', position: 3 };
  const edited = { ...snapshot, notes: [parseSplitNote(path, '1. [[Rest]]\n2. Rest', planPaths)] };
  assert.throws(() => changeSplit(edited, stale, friday, 'stale'), /changed/);
  snapshot = advance(snapshot, { action: 'reset' }, friday, 'reset');
  assert.equal(snapshot.state?.position, 0);
  assert.equal(snapshot.state?.completed, undefined);
  const restFirst = { ...note, items: [...note.items.slice(2), ...note.items.slice(0, 2)] };
  snapshot = advance({ ...snapshot, notes: [restFirst] }, { action: 'reset' }, friday, 'new-reset');
  assert.equal(currentSplit(snapshot, friday)?.kind, 'rest');
});

void test('standalone persists only the split files and reads external edits with a fresh repository', async (context) => {
  const vault = await mkdtemp(join(tmpdir(), 'rep-journal-split-'));
  context.after(() => rm(vault, { recursive: true, force: true }));
  await mkdir(join(vault, 'Other'));
  await writeFile(join(vault, 'Upper.md'), '# Upper');
  await writeFile(join(vault, 'Other', 'Upper.md'), '# Other upper');
  const store = standaloneSplits(vault, root);
  assert.deepEqual(await store.load(), { notes: [], state: null });
  const saved = await store.create({ title: 'Full rotation', items: [{ kind: 'plan', path: 'Upper.md' }, { kind: 'rest' }] });
  const creation = await readFile(join(vault, path), 'utf8');
  assert.match(creation, /\[\[Upper\.md\]\]/);
  const activated = await store.save({ ...splitExpectation(saved, path), action: 'activate' });
  const start = { ...splitExpectation(activated, path), action: 'start', position: 0 };
  const fresh = standaloneSplits(vault, root);
  const before = await readFile(join(vault, splitStatePath(root)), 'utf8');
  const attempts = await Promise.allSettled([store.save(start), fresh.save(start)]);
  assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1);
  const after = await readFile(join(vault, splitStatePath(root)), 'utf8');
  assert.notEqual(before, after);
  const loaded = await fresh.load();
  assert(loaded.state?.attempt);
  const finish = { ...splitExpectation(loaded, path), action: 'finish', attempt: loaded.state.attempt.id };
  await writeFile(join(vault, path), creation.replace('2. Rest', '2. Rest: Updated'));
  await assert.rejects(fresh.save(finish), /changed/);
  assert.equal(await readFile(join(vault, splitStatePath(root)), 'utf8'), after);
  assert.equal((await fresh.load()).notes[0].items.at(-1)?.kind, 'rest');
});

void test('standalone discovers splits and existing workout plans separately in a mixed Splits folder', async (context) => {
  const vault = await mkdtemp(join(tmpdir(), 'rep-journal-mixed-splits-'));
  context.after(() => rm(vault, { recursive: true, force: true }));
  const splits = `${root}/Splits`;
  const exercises = `${root}/Exercises`;
  await mkdir(join(vault, splits, 'Sub'), { recursive: true });
  await mkdir(join(vault, exercises));
  const exercise = exerciseFrontmatter({
    id: '4f582440-5564-42aa-87cb-01680c9ce92e', name: 'Bench Press', aliases: [], equipment: '',
    loadMode: 'weight', unit: 'lb', archived: false, measurements: ['weight', 'reps'],
  });
  await writeFile(join(vault, exercises, 'Bench Press.md'), `---\n${stringify(exercise)}---\n`);
  const push = `${splits}/Push.md`;
  const upper = `${splits}/Sub/Upper.md`;
  const rotation = `${splits}/Strength Workout.md`;
  await writeFile(join(vault, push), '# Push\n\n## Work\n### Bench Press\n1. Practice each rep\n');
  await writeFile(join(vault, upper), '# Upper\n\n## Work\n### Bench Press\n');
  await writeFile(join(vault, rotation), `# Strength\n\n1. [[${push}]]\n2. [[${upper}]]\n\n~~~md\n## Work\n### Bench Press\n~~~\n`);
  const plans = await listStandalonePlans(vault, root, new PlanPickerRepository(root));
  assert.deepEqual(plans.map(({ path }) => path), [push, upper]);
  const store = standaloneSplits(vault, root);
  const snapshot = await store.load();
  assert.deepEqual(snapshot.notes.map(({ path }) => path), [rotation]);
  const result = snapshot.notes[0];
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.items.flatMap((item) => item.kind === 'plan' ? [item.plan.path] : []), [push, upper]);
  await assert.rejects(store.create({ title: 'Invalid', items: [{ kind: 'plan', path: rotation }] }), /Choose a workout plan/);
});
