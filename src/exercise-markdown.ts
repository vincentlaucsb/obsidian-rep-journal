import { parse } from 'yaml';
import { readCatalogExercise } from './catalog.ts';
import type { Exercise } from './model.ts';

export function exerciseNoteHeader(text: string): RegExpExecArray | null {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(text);
  if (header?.index === 0) return header;
  if (/^\uFEFF?---[ \t]*\r?\n/.test(text) && /^set_ledger_id:/m.test(text)) {
    throw new Error('Exercise frontmatter needs a closing --- line.');
  }
  return null;
}

export function readNote(text: string): Exercise | null {
  const header = exerciseNoteHeader(text);
  return header ? readCatalogExercise(parse(header[1])) : null;
}
