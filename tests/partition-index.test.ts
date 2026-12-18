import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generate } from '../scripts/bench/generate.ts';
import { automaticCsv, toCsv } from '../src/exports.ts';
import { PartitionIndex } from '../src/repo/partitions.ts';
import { LedgerRecordCache } from '../src/repo/record-cache.ts';

void test('an unchanged partition skips validation and parsing, a move invalidates both, duplicates never poison a retry', async () => {
  const cache = new LedgerRecordCache();
  const [first, second] = generate(100).workouts;
  const a = [first];
  const b = [second];
  let reads = 0, parses = 0;
  const load = (version: string) => cache.partitions.read('month', version,
    async () => { reads++; return version; }, () => { parses++; return a; });
  await load('1');
  await load('1');
  assert.deepEqual([reads, parses], [1, 1]);
  await load('2');
  assert.deepEqual([reads, parses], [2, 2]);
  const index = new PartitionIndex();
  index.validate([a, b]);
  const sets = first.workout.sets;
  Object.defineProperty(first.workout, 'sets', { configurable: true, get() { throw new Error('revisited unchanged month'); } });
  index.validate([a, b]);
  Object.defineProperty(first.workout, 'sets', { configurable: true, value: sets });
  index.validate([[first, second], []]);
  const duplicate = structuredClone(second);
  duplicate.workout.sets[0].id = first.workout.sets[0].id;
  assert.throws(() => index.validate([a, [duplicate]]), /Duplicate set/);
  assert.throws(() => index.validate([a, [duplicate]]), /Duplicate set/);
  index.validate([b, a]);
  index.validate([]);
  index.validate([a, b]);
});

void test('automatic CSV can discard superseded encoding at a chunk boundary and retries with exact export bytes', async () => {
  const ledger = generate(10000);
  let checks = 0;
  assert.equal(await automaticCsv(ledger, () => ++checks === 1), undefined);
  assert.equal(checks, 1);
  assert.equal(await automaticCsv(ledger, () => false), toCsv(ledger));
});
