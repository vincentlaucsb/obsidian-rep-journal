import { errorMessage, localDate, makeId } from '../model.ts';
import { changeSplit, createSplitNote, isSplitNotePath, isWorkoutPlanInSplitFolder, parseSplitNote, parseSplitState, splitStatePath, type SplitSnapshot } from '../training-split.ts';

type Definition = { path: string } & ({ markdown: string } | { issue: string });

export interface SplitFiles {
  listNotes(): Promise<string[]>;
  listPlanPaths(): Promise<string[]>;
  readNote(path: string): Promise<string>;
  readState(path: string): Promise<string | undefined>;
  updateState(path: string, update: (text: string | undefined) => string): Promise<void>;
  createNote(path: string, markdown: string): Promise<void>;
}

export function createSplitRepository(root: string, files: SplitFiles, now = localDate) {
  const statePath = splitStatePath(root);
  async function definitions(): Promise<Definition[]> {
    const paths = (await files.listNotes()).filter((path) => isSplitNotePath(path, root));
    const entries = await Promise.all(paths.map(async (path) => {
      try {
        const markdown = await files.readNote(path);
        if (!isWorkoutPlanInSplitFolder(markdown)) return { path, markdown };
      } catch (error) {
        return { path, issue: errorMessage(error) };
      }
    }));
    return entries.filter((entry): entry is Definition => entry !== undefined);
  }
  async function planPaths(entries: Definition[]) {
    const excluded = new Set(entries.map(({ path }) => path));
    return (await files.listPlanPaths()).filter((path) => !excluded.has(path));
  }
  async function notes() {
    const entries = await definitions();
    if (!entries.length) return [];
    const plans = await planPaths(entries);
    const resolved = entries.map((entry) => 'markdown' in entry
      ? parseSplitNote(entry.path, entry.markdown, plans)
      : { ...entry, title: entry.path.slice(entry.path.lastIndexOf('/') + 1, -3), items: [] });
    return resolved.sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
  }
  async function load(): Promise<SplitSnapshot> {
    try {
      const [definitions, text] = await Promise.all([notes(), files.readState(statePath)]);
      return { notes: definitions, state: parseSplitState(text, root) };
    } catch (error) {
      return { notes: [], state: null, issue: errorMessage(error) };
    }
  }
  return {
    load,
    async save(command: unknown): Promise<SplitSnapshot> {
      const definitions = await notes();
      const revision = makeId();
      await files.updateState(statePath, (text) => {
        const updated = changeSplit({ notes: definitions, state: parseSplitState(text, root) }, command, now(), revision);
        return `${JSON.stringify(updated, null, 2)}\n`;
      });
      return load();
    },
    async create(draft: unknown): Promise<SplitSnapshot> {
      const { path, markdown } = createSplitNote(root, draft, await planPaths(await definitions()));
      await files.createNote(path, markdown);
      return load();
    },
  };
}
