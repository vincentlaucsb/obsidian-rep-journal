import { seed } from './seed.ts';
import type { Vault } from './vault.ts';

export const key = 'rep-journal:pages-demo:v1';
interface Snapshot {
  vault: Vault;
  positions: Record<string, string>;
  theme: string;
}

// A small journal fits in one atomic localStorage item. Never mutate the published
// snapshot on a failed write or overwrite revisions made in another tab.
export async function openDemo(storage?: Storage, positionError?: () => void) {
  let previous = storage?.getItem(key);
  const fresh = async (): Promise<Snapshot> => ({ vault: await seed(), positions: {}, theme: 'system' });
  let state = previous === null || previous === undefined ? await fresh() : JSON.parse(previous) as Snapshot;
  function save(next: Snapshot) {
    if (storage) {
      if (storage.getItem(key) !== previous) throw new Error('Demo changed in another tab. Reload before saving.');
      const text = JSON.stringify(next);
      try { storage.setItem(key, text); }
      catch { throw new Error('Could not save the demo. Free browser storage and try again.'); }
      previous = text;
    }
    state = next;
  }
  if (!previous) save(state);
  function savePositions(positions: Record<string, string>) {
    try { save({ ...state, positions }); }
    catch (error) { positionError?.(); throw error; }
  }
  return {
    initial: state.vault, theme: state.theme,
    readExport: (path: string) => state.vault.files[path],
    commit: async (vault: Vault) => save({ ...state, vault }),
    setTheme: (theme: string) => save({ ...state, theme }),
    reset: async () => save(await fresh()),
    positions: {
      get length() { return Object.keys(state.positions).length; },
      key: (i: number) => Object.keys(state.positions)[i] ?? null,
      getItem: (k: string) => state.positions[k] ?? null,
      setItem: (k: string, value: string) => savePositions({ ...state.positions, [k]: value }),
      removeItem(k: string) {
        const positions = { ...state.positions };
        delete positions[k];
        savePositions(positions);
      },
    },
  };
}
