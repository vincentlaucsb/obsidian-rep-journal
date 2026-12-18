// Load the comparison revision from a separate checkout with its own relative imports.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { ProgressIndex } from '../../src/progress-index.ts';
import { runProgressCli, type ProgressSvgRequest } from '../../src/progress-cli.ts';
import { strengthChartRange } from '../../standalone/strength-chart.ts';
import { toCsv } from '../../src/exports.ts';
import { generate } from './generate.ts';

const base = (path: string) => pathToFileURL(resolve(process.argv[2], path)).href;
/* eslint-disable no-unsanitized/method -- The CLI argument names a trusted checkout to run as the test oracle. */
const workflow = await import(base('src/journal-workflow.ts')) as typeof import('../../src/journal-workflow.ts');
const cli = await import(base('src/progress-cli.ts')) as typeof import('../../src/progress-cli.ts');
const chart = await import(base('standalone/strength-chart.ts')) as typeof import('../../standalone/strength-chart.ts');
const exports = await import(base('src/exports.ts')) as typeof import('../../src/exports.ts');
/* eslint-enable no-unsanitized/method -- End of oracle imports. */

for (const dominant of [false, true]) {
  const data = generate(10000, dominant);
  const choices = [...data.exercises];
  data.exercises = data.exercises.slice(0, -3);
  data.exercises[0].weightUnit = 'kg';
  const index = new ProgressIndex(data);
  const today = data.workouts.at(-1)!.workout.date;
  assert.equal(toCsv(data), exports.toCsv(data));
  for (const system of ['imperial', 'metric'] as const) {
    const unit = system === 'metric' ? 'kg' : 'lb';
    for (const { id } of choices) {
      const actual = index.report(id, unit, system);
      const expected = workflow.exerciseProgress(data, id, unit, system);
      assert.deepEqual(actual, expected);
      for (const range of ['1W', '1M', '3M', '6M', '1Y', 'Max'] as const) {
        assert.deepEqual(strengthChartRange(actual.trend, today, range), chart.strengthChartRange(expected.trend, today, range));
      }
    }
    for (const format of ['text', 'json', 'svg']) {
      const options = { exercise: choices[0].aliases[0], since: '2004-03-01', format };
      const read = async () => ({ data, unit } as const);
      const capture = async (request: ProgressSvgRequest) => JSON.stringify(request);
      assert.equal(await runProgressCli(options, read, capture), await cli.runProgressCli(options, read, capture));
    }
  }
}
process.stdout.write('Reports, chart ranges, CLI, SVG inputs and CSV exports agree.\n');
