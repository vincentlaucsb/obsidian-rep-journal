import { build } from 'esbuild';
import { expect, test } from '@playwright/test';
import { generate } from '../../scripts/bench/generate.ts';
import { workoutRows, workoutsFromRows } from '../../src/workout-csv.ts';

declare const quail: typeof import('quail-csv/single');

test('Quail single-file browser engine round-trips workout rows offline', async ({ page, context }) => {
  const bundle = await build({ entryPoints: ['quail-csv/single'], globalName: 'quail', bundle: true, write: false });
  const files = generate(1000).workouts;
  for (const file of files) file.path = file.path.replace('Rep Journal/Workouts/', '');
  const rows = workoutRows(files).map(row => row.map(value => String(value ?? '')));
  const requests: string[] = [];
  page.on('request', request => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });
  await context.setOffline(true);
  await page.setViewportSize({ width: 375, height: 667 });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(async rows => {
    const csv = await quail.createCSV();
    const encoded = csv.unparse(rows);
    return csv.parse(new TextEncoder().encode(encoded), { dynamicTyping: false });
  }, rows);
  expect(workoutsFromRows(result)).toEqual(files);
  expect(requests).toEqual([]);
});
