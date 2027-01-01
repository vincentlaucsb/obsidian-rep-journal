import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build, transform } from 'esbuild';
import { readContextOptions, workoutContext } from '../src/exports.ts';
import { isWorkoutFilePath, journalFolder, journalSettingsFile, parseJournalSettings, readMeasurementSystem, readRestTimerEnabled } from '../src/journal-paths.ts';
import { exerciseProgress, workoutStarters } from '../src/journal-workflow.ts';
import { errorMessage, isDate, isId, isRecord, isUnit, localDate, type WeightUnit } from '../src/model.ts';
import { DatedPlanRepository, PlanPickerRepository } from '../src/repo/plan-repository.ts';
import { weeklyCardioReport } from '../src/weekly-cardio.ts';
import { LedgerRecordCache } from '../src/repo/record-cache.ts';
import { storageFile } from '../src/repo/partitions.ts';
import { defaultMeasurementSystem, isMeasurementSystem, journalWeightUnit } from '../src/units.ts';
import { desktopHistory, readMonthlyVault, readJournalFolder, readJournalSettingsBytes, resolveImportVaultRoot, updateJournalSettings } from './import-vault.ts';
import { ensureMonthly } from './migrate.ts';
import { svelteNotices, sveltePlugin } from './svelte-esbuild.ts';
import {
  addStandaloneStarter, editStandaloneExercise, editStandaloneWorkout, listStandaloneDatedPlans, listStandalonePlans, readStandalonePlan, readStandaloneRecords, refreshStandaloneCsv, rememberStandaloneExercises, saveStandaloneExport,
  saveStandaloneSet, standaloneSplits,
} from './standalone-vault.ts';

const host = '127.0.0.1';
const postRoutes = new Set(['/api/file-history', '/api/sets', '/api/workout-edits', '/api/exercises', '/api/exports', '/api/context', '/api/settings',
  '/api/splits', '/api/split-rotation', '/api/workout-changes']);
const assets = new Map([
  ['/', { file: 'standalone/index.html', type: 'text/html' }],
  ['/bootstrap.js', { file: 'standalone/bootstrap.ts', type: 'text/javascript' }],
  ['/drafts.js', { file: 'standalone/drafts.ts', type: 'text/javascript' }],
  ['/icons.js', { file: 'standalone/icons.ts', type: 'text/javascript' }],
  ['/popover-fn.js', { file: 'node_modules/@oddbird/popover-polyfill/dist/popover-fn.js', type: 'text/javascript' }],
  ['/popover-license.txt', { file: 'node_modules/@oddbird/popover-polyfill/LICENSE', type: 'text/plain' }],
  ['/units.js', { file: 'src/units.ts', type: 'text/javascript' }],
  ['/strength-chart.js', { file: 'standalone/strength-chart.ts', type: 'text/javascript' }],
  ['/svgplot/charts.js', { file: 'node_modules/svgplot-wasm/charts.js', type: 'text/javascript' }],
  ['/svgplot/line.js', { file: 'node_modules/svgplot-wasm/line.js', type: 'text/javascript' }],
  ['/svgplot/line-engine.mjs', { file: 'node_modules/svgplot-wasm/line-engine.mjs', type: 'text/javascript' }],
  ['/svgplot/line-engine.wasm', { file: 'node_modules/svgplot-wasm/line-engine.wasm', type: 'application/wasm' }],
  ['/style.css', { file: 'styles.css', type: 'text/css' }],
]);

function send(response: ServerResponse, status: number, type: string, content: string | Buffer): void {
  response.writeHead(status, {
    'Content-Type': type === 'application/wasm' ? type : `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  response.end(content);
}

function json(response: ServerResponse, status: number, body: unknown): void {
  send(response, status, 'application/json', JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > 1024 * 1024) throw new Error('This change is too large.');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
}

export async function startStandalone(vault: string, port = 4317, unit: WeightUnit = 'lb') {
  const root = await resolveImportVaultRoot(vault);
  const folder = await readJournalFolder(root);
  async function loadDisplaySettings() {
    const bytes = await readJournalSettingsBytes(root);
    const settings = bytes ? parseJournalSettings(bytes.toString('utf8')) : {};
    return { measurementSystem: readMeasurementSystem(settings, defaultMeasurementSystem(unit)), restTimerEnabled: readRestTimerEnabled(settings) };
  }
  const loadMeasurementSystem = async () => (await loadDisplaySettings()).measurementSystem;
  const records = new LedgerRecordCache();
  let migrationError: string | undefined;
  let opening: Promise<void> | undefined;
  function openMonthly(): Promise<void> {
    opening ??= ensureMonthly(root, folder)
      .then(() => { migrationError = undefined; }, (error: unknown) => {
        migrationError = 'Workout migration stopped. ' + errorMessage(error) + ' Repair the source files and reload the journal.';
      })
      .finally(() => { opening = undefined; });
    return opening;
  }
  await openMonthly();
  const history = desktopHistory(root, folder);
  function unreadableMonths(issues: { code: string; path: string }[]): string[] {
    const prefix = folder + '/Workouts/';
    return issues.filter(issue => issue.code === 'VAULT_RECORD_UNREADABLE' &&
      issue.path.startsWith(prefix) && /^\d{4}-\d{2}\.csv$/.test(issue.path.slice(prefix.length)))
      .map(issue => issue.path.slice(prefix.length, -4));
  }
  async function read(date?: string) {
    if (!migrationError) history.observe();
    const vault = await readMonthlyVault(root, folder, records, date);
    if (migrationError) {
      vault.data.issues.unshift(migrationError);
      vault.issues.unshift({ code: 'VAULT_RECORD_UNREADABLE', path: folder + '/Workouts', message: migrationError });
    }
    return vault;
  }
  const store = { root, folder, records, read };
  const plans = new DatedPlanRepository(folder);
  const planPicker = new PlanPickerRepository(folder);
  const splits = standaloneSplits(root, folder);
  const hash = createHash('sha256').update(root);
  if (folder !== journalFolder) hash.update('\0').update(folder);
  const vaultKey = hash.digest('hex').slice(0, 24);
  let automaticCsvError: string | undefined;
  const reportAutomaticCsv = (message?: string): void => { automaticCsvError = message; };
  async function refreshAutomaticCsv(): Promise<void> {
    try {
      await refreshStandaloneCsv(store);
      reportAutomaticCsv();
    } catch (error: unknown) {
      reportAutomaticCsv(errorMessage(error));
      throw error;
    }
  }
  let authority = '';
  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) json(response, 400, { error: errorMessage(error) });
      else response.end();
    });
  });
  const workoutsFolder = `${folder}/Workouts`;
  let workoutCursor = 0;
  function invalidateJournal() {
    workoutCursor++;
  }
  function workoutChanged(relative: string) {
    if (!migrationError && relative.endsWith('.csv')) history.observe();
    if (!relative || /^\d{4}$/.test(relative) || storageFile(relative) || isWorkoutFilePath(workoutsFolder + '/' + relative, folder)) {
      invalidateJournal();
    }
  }

  // Watch only the two source trees and the settings file at the vault root.
  // A missing tree needs a nonrecursive parent watcher until it exists.
  function watchSource(directory: string, changed: (relative: string) => void) {
    const parts = directory ? directory.split('/') : [];
    let current: FSWatcher | undefined;
    function start() {
      if (current) return;
      for (let depth = parts.length; depth >= 0; depth--) {
        const parent = depth < parts.length;
        try {
          const watcher = watch(resolve(root, ...parts.slice(0, depth)), {
            recursive: Boolean(directory) && !parent, persistent: false,
          }, (_event, filename) => {
            if (current !== watcher) return;
            if (!parent) {
              changed(filename?.split('\\').join('/') ?? '');
              return;
            }
            if (filename !== null && filename !== parts[depth]) return;
            invalidateJournal();
            watcher.close();
            current = undefined;
            start();
          });
          current = watcher;
          watcher.on('error', () => {
            if (current !== watcher) return;
            current = undefined;
            watcher.close();
            invalidateJournal();
          });
          break;
        } catch {
          // Try the nearest existing parent.
        }
      }
    }
    server.once('close', () => { current?.close(); current = undefined; });
    return start;
  }
  server.once('close', () => history.cancelObservation());
  const watchers = [
    watchSource(workoutsFolder, workoutChanged),
    watchSource(`${folder}/Exercises`, invalidateJournal),
    watchSource('', path => { if (!path || path === journalSettingsFile) invalidateJournal(); }),
  ];

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.host !== authority) {
      json(response, 403, { error: 'Open Rep Journal from its local address.' });
      return;
    }
    const url = new URL(request.url ?? '/', `http://${authority}`);
    if (request.method === 'POST' && postRoutes.has(url.pathname)) {
      if (request.headers.origin !== `http://${authority}` || request.headers['content-type']?.split(';')[0] !== 'application/json') {
        json(response, 403, { error: 'Save changes from the local Rep Journal app.' });
        return;
      }
      const input = await readJson(request);
      if (migrationError && (url.pathname === '/api/workout-edits' || url.pathname === '/api/sets')) {
        throw new Error(migrationError);
      }
      if (url.pathname === '/api/file-history') {
        if (await readJournalFolder(root) !== folder) throw new Error('Journal folder changed. Restart the server.');
        const result = await history.fileHistory(input);
        if (result.restored) {
          invalidateJournal();
          await openMonthly();
          await refreshAutomaticCsv().catch(() => { result.warning = 'Month restored. Automatic export needs attention.'; });
        }
        json(response, 200, result);
      } else if (url.pathname === '/api/workout-changes') {
        if (!isRecord(input) || (input.paths !== null && (!Array.isArray(input.paths) || !input.paths.every((path): path is string => typeof path === 'string')))) {
          throw new Error('Choose workout files.');
        }
        const { data, issues } = await store.read();
        const months = unreadableMonths(issues);
        if (issues.length > months.length) throw new Error(data.issues[0]);
        const requested = input.paths === null ? undefined : new Set(input.paths);
        const files = requested ? data.workouts.filter(file => requested.has(file.path)) : data.workouts;
        json(response, 200, { files, unreadable: [], unreadableMonths: months });
      } else if (url.pathname === '/api/splits') {
        json(response, 200, await splits.create(input));
      } else if (url.pathname === '/api/split-rotation') {
        json(response, 200, await splits.save(input));
      } else if (url.pathname === '/api/settings') {
        if (!isRecord(input)) throw new Error('Invalid journal settings.');
        const changes: Record<string, unknown> = {};
        if ('restTimerEnabled' in input) {
          if (typeof input.restTimerEnabled !== 'boolean') throw new Error('Invalid rest timer setting.');
          changes.restTimerEnabled = input.restTimerEnabled;
        }
        if ('measurementSystem' in input || !('restTimerEnabled' in input)) {
          if (!isMeasurementSystem(input.measurementSystem)) throw new Error('Choose Metric or Imperial.');
          changes.measurementSystem = input.measurementSystem;
        }
        await updateJournalSettings(root, changes);
        json(response, 200, {});
      }
      else if (url.pathname === '/api/workout-edits') {
        json(response, 200, { ...await editStandaloneWorkout(store, input, localDate(), reportAutomaticCsv, await loadMeasurementSystem()), historyWarning: history.historyWarning });
      }
      else if (url.pathname === '/api/exercises') {
        const saved = isRecord(input) && 'starterId' in input
          ? await addStandaloneStarter(store, input.starterId, reportAutomaticCsv)
          : await editStandaloneExercise(store, input, journalWeightUnit(await loadMeasurementSystem()), reportAutomaticCsv);
        json(response, 200, saved);
      }
      else if (url.pathname === '/api/sets') {
        const system = await loadMeasurementSystem();
        json(response, 200, { ...await saveStandaloneSet(store, input, journalWeightUnit(system), reportAutomaticCsv, system), historyWarning: history.historyWarning });
      }
      else if (url.pathname === '/api/context') {
        const context = readContextOptions(input);
        json(response, 200, { text: workoutContext((await store.read()).data, context, journalWeightUnit(await loadMeasurementSystem())) });
      } else {
        if (!isRecord(input)) throw new Error('Choose an export format.');
        const { format } = input;
        if (format === 'automatic-csv') {
          await refreshAutomaticCsv();
          json(response, 200, {});
        } else if (format === 'csv' || format === 'json') {
          json(response, 200, { path: await saveStandaloneExport(store, format) });
        } else throw new Error('Choose an export format.');
      }
    } else if (request.method !== 'GET') {
      json(response, 405, { error: 'Unsupported request.' });
    } else if (url.pathname === '/api/workout-files') {
      for (const start of watchers) start();
      const since = Number(url.searchParams.get('since'));
      // A month may contain many sessions. A legacy file can signal a sync conflict.
      json(response, 200, { cursor: workoutCursor, paths: since === workoutCursor ? [] : null });
    } else if (url.pathname === '/api/journal' || url.pathname === '/api/journal/today') {
      const today = localDate();
      const preview = url.pathname === '/api/journal/today';
      if (migrationError) await openMonthly();
      const [{ data, issues }, settings] = await Promise.all([
        read(preview ? today : undefined), loadDisplaySettings(),
      ]);
      if (!data.issues.length) rememberStandaloneExercises(store, data.exercises);
      const datedPlans = preview ? [] : await listStandaloneDatedPlans(root, folder, data, plans);
      json(response, 200, { ...data, unreadableMonths: unreadableMonths(issues), datedPlans, starters: workoutStarters(data), today, unit: journalWeightUnit(settings.measurementSystem), ...settings, vaultKey });
    } else if (url.pathname === '/api/records') {
      json(response, 200, await readStandaloneRecords(store));
    } else if (url.pathname === '/api/exports') {
      json(response, 200, { automaticCsvError });
    } else if (url.pathname === '/api/weekly-cardio') {
      const week = url.searchParams.get('week') ?? undefined;
      if (week !== undefined && (!isDate(week) || new Date(week).getUTCDay() !== 1)) throw new Error('Choose a week starting on Monday.');
      const { data } = await store.read();
      json(response, 200, weeklyCardioReport(data, localDate(), week));
    } else if (url.pathname === '/api/progress') {
      const exerciseId = url.searchParams.get('exercise');
      if (exerciseId !== null && !isId(exerciseId)) throw new Error('Choose an exercise.');
      const { data } = await store.read();
      const system = await loadMeasurementSystem();
      json(response, 200, exerciseProgress(data, exerciseId, journalWeightUnit(system), system));
    } else if (url.pathname === '/api/plans') {
      json(response, 200, await listStandalonePlans(root, folder, planPicker));
    } else if (url.pathname === '/api/splits') {
      json(response, 200, await splits.load());
    } else if (url.pathname === '/api/plan') {
      json(response, 200, await readStandalonePlan(store, folder, url.searchParams.get('path') ?? ''));
    } else if (url.pathname === '/app.js') {
      const { outputFiles } = await build({
        entryPoints: [fileURLToPath(new URL('../standalone/app.ts', import.meta.url))],
        bundle: true,
        format: 'esm',
        target: 'es2020',
        write: false,
        plugins: [sveltePlugin],
        banner: { js: `/*! Svelte and bundled dependencies\n${svelteNotices.join('\n')}\n*/` },
      });
      send(response, 200, 'text/javascript', outputFiles[0].text);
    } else {
      const asset = assets.get(url.pathname);
      if (!asset) {
        json(response, 404, { error: 'Page not found.' });
        return;
      }
      const content = await readFile(new URL(`../${asset.file}`, import.meta.url));
      if (asset.file.endsWith('.ts')) {
        const { code } = await transform(content.toString('utf8'), { loader: 'ts', format: 'esm', target: 'es2020', sourcefile: asset.file });
        send(response, 200, asset.type, code);
      } else {
        send(response, 200, asset.type, content);
      }
    }
  }

  await new Promise<void>((resolveListening, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const address = server.address();
      if (address && typeof address !== 'string') authority = `${host}:${address.port}`;
      for (const start of watchers) start();
      resolveListening();
    });
  });
  void refreshAutomaticCsv().catch(() => undefined);
  return { server, origin: `http://${authority}` };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: { vault: { type: 'string' }, port: { type: 'string' }, unit: { type: 'string' } } });
    const port = Number(values.port ?? '4317');
    const unit = values.unit ?? 'lb';
    if (!values.vault || !Number.isInteger(port) || port < 1 || port > 65535 || !isUnit(unit)) {
      throw new Error('Usage: npm run standalone -- --vault PATH [--port 4317] [--unit lb|kg]');
    }
    const { origin } = await startStandalone(values.vault, port, unit);
    process.stdout.write(`Rep Journal is ready at ${origin}\n`);
  } catch (error: unknown) {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
}
