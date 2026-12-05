import type { PlanNote } from './journal-workflow.ts';
import { isDate, isId, isRecord } from './model.ts';

export const splitFolder = (root: string) => `${root}/Splits`;
export const splitStatePath = (root: string) => `${splitFolder(root)}/rotation.json`;
const maxItems = 100;

export type SplitItem = { kind: 'plan'; plan: PlanNote } | { kind: 'rest'; note?: string };
export type SplitNote = PlanNote & { items: SplitItem[]; issue?: string };
type Attempt = { id: string; position: number; path: string; started: string };
export interface SplitState {
  version: 1;
  revision: string;
  path: string;
  position: number;
  available: string;
  completed?: { title: string; date: string };
  attempt?: Attempt;
}
export interface SplitSnapshot { notes: SplitNote[]; state: SplitState | null; issue?: string }
export type SplitView =
  | { kind: 'complete'; title: string; next?: string }
  | { kind: 'rest'; position: number; note?: string; next: { title: string; date: string } }
  | { kind: 'plan'; position: number; plan: PlanNote; attempt?: Attempt }
  | { kind: 'unavailable'; issue: string };
type Expect = { revision: string | null; path: string; signature: string };
export type SplitCommand = Expect & (
  | { action: 'activate' | 'reset' }
  | { action: 'start' | 'skip'; position: number }
  | { action: 'finish' | 'stop'; attempt: string }
);
export type SplitDraftItem = { kind: 'plan'; path: string } | { kind: 'rest'; note?: string };
export interface SplitDraft { title: string; items: SplitDraftItem[] }

export function isSplitNotePath(path: string, root: string): boolean {
  const prefix = `${splitFolder(root)}/`;
  return path.startsWith(prefix) && /^[^/\\]+\.md$/i.test(path.slice(prefix.length));
}

const planTitle = (path: string) => path.slice(path.lastIndexOf('/') + 1, -3);

function splitBody(markdown: string): Array<{ line: string; index: number }> | undefined {
  const lines = markdown.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  let start = 0;
  if (lines[0].trimEnd() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && /^(?:---|\.{3})[ \t]*$/.test(line));
    if (end < 0) return;
    start = end + 1;
  }
  const body: Array<{ line: string; index: number }> = [];
  let fence: string | undefined;
  let commentEnd: string | undefined;
  for (let index = start; index < lines.length; index++) {
    const line = lines[index];
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (commentEnd) {
      if (line.includes(commentEnd)) commentEnd = undefined;
      continue;
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) { fence = marker[1]; continue; }
    const comment = /^ {0,3}(<!--|%%)/.exec(line);
    if (comment) {
      const end = comment[1] === '<!--' ? '-->' : '%%';
      if (!line.includes(end, comment[0].length)) commentEnd = end;
      continue;
    }
    body.push({ line, index });
  }
  return body;
}

export function isWorkoutPlanInSplitFolder(markdown: string): boolean {
  let section = false;
  for (const { line } of splitBody(markdown) ?? []) {
    if (/^ {0,3}##[ \t]+\S/.test(line)) section = true;
    if (section && /^ {0,3}###[ \t]+\S/.test(line)) return true;
  }
  return false;
}

export function parseSplitNote(path: string, markdown: string, plans: readonly string[]): SplitNote {
  let title = planTitle(path);
  let foundTitle = false;
  const items: SplitItem[] = [];
  const fail = (issue: string): SplitNote => ({ path, title, items: [], issue });
  const body = splitBody(markdown);
  if (!body) return fail('Line 1: Close the note properties with a line containing ---.');
  for (const { line, index } of body) {
    const heading = /^ {0,3}#[ \t]+(.+)$/.exec(line)?.[1].trim();
    if (heading && !foundTitle) { title = heading; foundTitle = true; }
    const match = /^ {0,3}\d{1,9}[.)](?:[ \t]+(.*)|$)/.exec(line);
    if (!match) continue;
    const content = match[1]?.trim() ?? '';
    const link = /^\[\[([^\x5b\]#|]+)(?:\|([^\x5b\]]+))?\]\]$/.exec(content);
    const rest = /^rest(?:\s*[-:]\s*(\S.*))?$/i.exec(content);
    if (link) {
      const linkedPath = link[1].trim();
      const source = linkedPath.toLowerCase();
      const target = source.replace(/\.md$/i, '');
      const exact = !source.endsWith('.md') ? [] : plans.includes(linkedPath) ? [linkedPath]
        : plans.filter((candidate) => candidate.toLowerCase() === source);
      const matches = exact.length ? exact : plans.filter((candidate) => {
        const stem = candidate.slice(0, -3).toLowerCase();
        return (target.includes('/') ? stem : planTitle(candidate).toLowerCase()) === target;
      });
      if (matches.length !== 1) {
        return fail(`Line ${index + 1}: ${matches.length ? 'More than one note matches' : 'Could not find'} “${link[1].trim()}”. Use its vault-relative path.`);
      }
      items.push({ kind: 'plan', plan: { path: matches[0], title: link[2]?.trim() || planTitle(matches[0]) } });
    } else if (rest) {
      items.push(rest[1] ? { kind: 'rest', note: rest[1].trim() } : { kind: 'rest' });
    } else return fail(`Line ${index + 1}: Use a workout plan link such as [[${content || 'Upper'}]] or a rest day such as Rest - optional easy cardio.`);
    if (items.length > maxItems) return fail(`A split can have up to ${maxItems} items.`);
  }
  if (!items.some(({ kind }) => kind === 'plan')) return fail('Add at least one workout plan to the numbered list.');
  return { path, title, items };
}

export function createSplitNote(folder: string, value: unknown, plans: readonly string[]): { path: string; markdown: string } {
  if (!isRecord(value) || typeof value.title !== 'string' || !Array.isArray(value.items)) throw new Error('Name the split and add its items.');
  const title = value.title.trim();
  if (!title || title.length > 120 || /\p{Cc}/u.test(title)) throw new Error('Enter a split name of 1 to 120 characters on one line.');
  if (value.items.length > maxItems) throw new Error(`A split can have up to ${maxItems} items.`);
  const rows = value.items.map((item: unknown, index) => {
    if (isRecord(item) && item.kind === 'plan' && typeof item.path === 'string' &&
      !/[#|[\]\p{Cc}]/u.test(item.path) && plans.includes(item.path)) return `${index + 1}. [[${item.path}]]`;
    if (isRecord(item) && item.kind === 'rest' && (item.note === undefined || typeof item.note === 'string')) {
      const note = item.note?.trim();
      if (note && (note.length > 500 || /\p{Cc}/u.test(note))) throw new Error('Enter the rest-day note on one line with at most 500 characters.');
      return `${index + 1}. Rest${note ? ` - ${note}` : ''}`;
    }
    throw new Error(`Choose a workout plan or rest day for item ${index + 1}.`);
  });
  const stem = title.replace(/[<>:"/\\|?*#[\]]+/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
  const filename = !stem || reserved.test(stem) ? `Split - ${stem || 'Training'}` : stem;
  const path = `${splitFolder(folder)}/${filename}.md`;
  const markdown = `# ${title}\n\n${rows.join('\n')}\n`;
  const note = parseSplitNote(path, markdown, plans);
  if (note.issue) throw new Error(note.issue);
  return { path, markdown };
}

const positionIsValid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < maxItems;

export function parseSplitState(text: string | undefined, root: string): SplitState | null {
  if (text === undefined) return null;
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || value.version !== 1 || !isId(value.revision) || typeof value.path !== 'string' ||
    !isSplitNotePath(value.path, root) || !positionIsValid(value.position) || !isDate(value.available) ||
    (value.completed !== undefined && (!isRecord(value.completed) || typeof value.completed.title !== 'string' || !isDate(value.completed.date))) ||
    (value.attempt !== undefined && (!isRecord(value.attempt) || !isId(value.attempt.id) || !positionIsValid(value.attempt.position) ||
      typeof value.attempt.path !== 'string' || !isDate(value.attempt.started)))) {
    throw new Error('The training split rotation file is invalid.');
  }
  return value as unknown as SplitState;
}

function addDays(date: string, days: number): string {
  const utc = new Date(`${date}T00:00:00Z`);
  utc.setUTCDate(utc.getUTCDate() + days);
  return utc.toISOString().slice(0, 10);
}

export function currentSplit(snapshot: SplitSnapshot, today: string): SplitView | undefined {
  const state = snapshot.state;
  if (snapshot.issue) return { kind: 'unavailable', issue: snapshot.issue };
  if (!state) return;
  const note = snapshot.notes.find(({ path }) => path === state.path);
  if (!note || note.issue) return { kind: 'unavailable', issue: note?.issue ?? 'The active training split note is unavailable.' };
  let position = state.position % note.items.length;
  let date = state.available;
  const advance = () => { position = (position + 1) % note.items.length; };
  if (state.completed && today < state.available) {
    const title = state.completed.title;
    while (true) {
      const item = note.items[position];
      if (item.kind === 'plan') return { kind: 'complete', title, next: item.plan.title };
      advance();
    }
  }
  while (true) {
    const item = note.items[position];
    if (item.kind === 'plan') {
      const attempt = state.attempt?.position === position && state.attempt.path === item.plan.path ? state.attempt : undefined;
      return { kind: 'plan', position, plan: item.plan, attempt };
    }
    if (date < today) {
      date = addDays(date, 1);
      advance();
      continue;
    }
    let next = position;
    let until = date;
    while (true) {
      next = (next + 1) % note.items.length;
      until = addDays(until, 1);
      const upcoming = note.items[next];
      if (upcoming.kind === 'plan') return { kind: 'rest', position, note: item.note, next: { title: upcoming.plan.title, date: until } };
    }
  }
}

export function splitExpectation(snapshot: SplitSnapshot, path: string): Expect {
  return {
    revision: snapshot.state?.revision ?? null,
    path,
    signature: JSON.stringify(snapshot.notes.find((note) => note.path === path)?.items ?? []),
  };
}

export function changeSplit(snapshot: SplitSnapshot, raw: unknown, today: string, revision: string): SplitState {
  if (!isRecord(raw) || typeof raw.path !== 'string') throw new Error('Choose a training split.');
  const { state } = snapshot;
  const expected = splitExpectation(snapshot, raw.path);
  if (raw.revision !== expected.revision || raw.signature !== expected.signature) {
    throw new Error('The split changed. Review Today or Plans and try again.');
  }
  const note = snapshot.notes.find(({ path }) => path === raw.path);
  if (!note || note.issue) throw new Error(note?.issue ?? 'The training split note is unavailable.');
  const initial: SplitState = { version: 1, revision, path: note.path, position: 0, available: today };
  if (raw.action === 'activate') return initial;
  if (state?.path !== note.path) throw new Error('This training split is no longer active.');
  if (raw.action === 'reset') return initial;
  const current = currentSplit(snapshot, today);
  if (current?.kind !== 'plan' && current?.kind !== 'rest') throw new Error('The next training split turn is unavailable.');
  const updated: SplitState = { ...initial, position: current.position };
  if (raw.action === 'start' && current.kind === 'plan' && !current.attempt && raw.position === current.position) {
    return { ...updated, attempt: { id: revision, position: current.position, path: current.plan.path, started: today } };
  }
  const following = (current.position + 1) % note.items.length;
  if (raw.action === 'skip' && raw.position === current.position) return { ...updated, position: following };
  if (current.kind === 'plan' && current.attempt && raw.attempt === current.attempt.id) {
    if (raw.action === 'stop') return updated;
    if (raw.action === 'finish') {
      return { ...updated, position: following, available: addDays(today, 1), completed: { date: today, title: current.plan.title } };
    }
  }
  throw new Error('This training split turn changed. Review Today and try again.');
}
