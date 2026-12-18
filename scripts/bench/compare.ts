import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import process from 'node:process';

interface Report {
  repetitions: number;
  node: string;
  cpu: string;
  results: Array<{
    count: number;
    storage: { workoutBytes: number; withExport: number; workoutFiles: number };
    samples: Record<string, { median: number; p95: number }>;
  }>;
}

interface MemoryReport {
  node: string;
  cpu: string;
  results: Array<{ count: number } & Record<'fixtureOnly' | 'loaded' | 'indexed' | 'two' | 'browsed', { heapUsed: number }>>;
}

function load<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function delta(base: number, head: number): string {
  if (base === 0) return head === 0 ? '—' : 'new';
  const change = (head / base - 1) * 100;
  const percentage = change.toFixed(change < -99.9 ? 3 : 1) + '%';
  return Math.abs(change) < 15 ? percentage : '**' + percentage + '**';
}

const before = load<Report>(process.argv[2]);
const after = load<Report>(process.argv[3]);
assert.equal(before.node, after.node);
assert.equal(before.cpu, after.cpu);
assert.equal(before.repetitions, after.repetitions);
const lines = [
  '## Journal benchmark comparison',
  '',
  before.node + ' on ' + before.cpu + ', ' + before.repetitions + ' runs. Negative changes are faster or smaller. ' +
    'Bold highlights changes of at least 15%. CI does not enforce latency thresholds.',
  '',
  '| Sets | Operation | Before (median / p95 ms) | After (median / p95 ms) | Median change |',
  '| ---: | :--- | ---: | ---: | ---: |',
];
for (const head of after.results) {
  const base = before.results.find(r => r.count === head.count);
  assert(base);
  for (const [name, b] of Object.entries(head.samples)) {
    const a = base.samples[name];
    const first = ['buildIndex', 'firstReport', 'firstSwitch', 'externalEdit'].includes(name);
    const format = (s: typeof b) => first ? String(s.median) : s.median + ' / ' + s.p95;
    lines.push('| ' + [head.count, name, a ? format(a) : '—', format(b), a ? delta(a.median, b.median) : 'new'].join(' | ') + ' |');
  }
}
lines.push('', 'Single observations omit p95. The afterInsert, afterEdit and afterDelete rows time outstanding background work.',
  '', '| Sets | Workout bytes before | After | Change | Files before / after | Journal with export before / after (bytes) |',
  '| ---: | ---: | ---: | ---: | ---: | ---: |');
for (const { count, storage: b } of after.results) {
  const a = before.results.find(r => r.count === count)!.storage;
  lines.push('| ' + [count, a.workoutBytes, b.workoutBytes, delta(a.workoutBytes, b.workoutBytes),
    a.workoutFiles + ' / ' + b.workoutFiles, a.withExport + ' / ' + b.withExport].join(' | ') + ' |');
}
if (process.argv[4] || process.argv[5]) {
  const base = load<MemoryReport>(process.argv[4]);
  const head = load<MemoryReport>(process.argv[5]);
  for (const report of [base, head]) {
    assert.equal(report.node, before.node);
    assert.equal(report.cpu, before.cpu);
  }
  lines.push('', 'Retained JS heap above the in-memory vault after forced GC. Each stage includes the preceding stages.',
    '', '| Sets | Stage | Before (MB) | After (MB) | Change |', '| ---: | --- | ---: | ---: | ---: |');
  for (const b of head.results) {
    const a = base.results.find(r => r.count === b.count);
    assert(a);
    for (const stage of ['loaded', 'indexed', 'two', 'browsed'] as const) {
      const start = a[stage].heapUsed - a.fixtureOnly.heapUsed;
      const end = b[stage].heapUsed - b.fixtureOnly.heapUsed;
      lines.push('| ' + [b.count, stage, (start / 1e6).toFixed(2), (end / 1e6).toFixed(2), delta(start, end)].join(' | ') + ' |');
    }
  }
}
process.stdout.write(lines.join('\n') + '\n');
