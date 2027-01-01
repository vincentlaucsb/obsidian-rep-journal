import { mountJournal, type JournalAdapter } from './app.js';

const root = document.querySelector<HTMLElement>('#journal');
const browser = root?.ownerDocument.defaultView;
if (!root || !browser) throw new Error('Rep Journal needs a browser window.');

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  if (!browser) throw new Error('Rep Journal needs a browser window.');
  const response = await browser.fetch(path, options);
  const result: unknown = await response.json();
  if (!response.ok) {
    const message = result && typeof result === 'object' && 'error' in result ? result.error : null;
    throw new Error(typeof message === 'string' ? message : 'Rep Journal could not complete the request.');
  }
  // The version-matched local server produces the response for each adapter method.
  return result as T;
}

function post<T>(path: string, input: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
}

mountJournal(root, {
  watchWorkoutFiles(onChange) {
    const cancel = new AbortController();
    let cursor = 0;
    let timer: number;
    const check = async () => {
      try {
        if (document.hidden) return;
        const changes = await request<{ cursor: number; paths: string[] | null }>(
          `/api/workout-files?since=${cursor}`, { signal: cancel.signal },
        );
        if (!cancel.signal.aborted && (!changes.paths || changes.paths.length)) await onChange(changes.paths);
        cursor = changes.cursor;
      } catch {
        // A temporarily unavailable server will be checked again with the previous listing.
      } finally {
        if (!cancel.signal.aborted) timer = browser.setTimeout(() => { void check(); }, 3000);
      }
    };
    void check();
    return () => { cancel.abort(); browser.clearTimeout(timer); };
  },
  fileHistory: input => post('/api/file-history', input),
  readWorkoutFiles: (paths) => post('/api/workout-changes', { paths }),
  async loadJournal(_refreshCsv, openToday) {
    if (openToday) openToday(await request('/api/journal/today'));
    return request('/api/journal');
  },
  saveMeasurementSystem: async (measurementSystem) => { await post('/api/settings', { measurementSystem }); },
  saveRestTimerEnabled: async (restTimerEnabled) => { await post('/api/settings', { restTimerEnabled }); },
  enablePopover: async () => {
    const { apply, isSupported } = await import('/popover-fn.js');
    if (!isSupported()) apply();
  },
  listPlans: () => request('/api/plans'),
  loadSplits: () => request('/api/splits'),
  createSplit: (draft) => post('/api/splits', draft),
  saveSplit: (command) => post('/api/split-rotation', command),
  readPlan: (path) => request('/api/plan?path=' + encodeURIComponent(path)),
  makeSetId: () => browser.crypto.randomUUID(),
  async saveSet(input) {
    const saved = await post<Awaited<ReturnType<JournalAdapter['saveSet']>>>('/api/sets', input);
    const checkedRecords = request<Record<string, string[]>>('/api/records');
    void checkedRecords.catch(() => undefined);
    return { ...saved, checkedRecords };
  },
  editWorkout: (input) => post('/api/workout-edits', input),
  saveExercise: (input) => post('/api/exercises', input),
  addStarter: (starterId) => post('/api/exercises', { starterId }),
  readProgress: (id) => request(id ? `/api/progress?exercise=${encodeURIComponent(id)}` : '/api/progress'),
  readWeeklyCardio: (week) => request(week ? `/api/weekly-cardio?week=${encodeURIComponent(week)}` : '/api/weekly-cardio'),
  drawWeeklyCardio: async (host, options) => (await import('/svgplot/charts.js')).pieChart(host, options),
  drawStrengthChart: async (host, options) => (await import('/svgplot/charts.js')).lineChart(host, options),
  drawWeeklyVolumeChart: async (host, options) => (await import('/svgplot/charts.js')).barChart(host, options),
  saveExport: async (format) => (await post<{ path: string }>('/api/exports', { format })).path,
  refreshAutomaticCsv: async () => { await post('/api/exports', { format: 'automatic-csv' }); },
  readAutomaticCsvError: async () => (await request<{ automaticCsvError?: string }>('/api/exports')).automaticCsvError,
  prepareContext: async (input) => (await post<{ text: string }>('/api/context', input)).text,
} satisfies JournalAdapter, (tag) => document.createElement(tag));
