import type { PlanNote } from '../src/journal-workflow.ts';
import type { SplitDraft, SplitNote, SplitSnapshot, SplitView } from '../src/training-split.ts';

type ElementOptions = Record<string, string | number | undefined>;
type Action = () => void | Promise<void>;
type Controls = {
  el<Tag extends keyof HTMLElementTagNameMap>(this: void, tag: Tag, options?: ElementOptions, ...children: Array<Node | string | undefined>): HTMLElementTagNameMap[Tag];
  button(this: void, label: string, action: Action, options?: { className?: string; label?: string; disabled?: boolean }): HTMLButtonElement;
};

export type SplitBuilder = SplitDraft & { planPath: string };

export function renderSplitBuilder(
  { el, button }: Controls, draft: SplitBuilder, plans: PlanNote[], busy: boolean, error: string,
  cancel: Action, save: Action, render: Action,
): HTMLElement {
  const name = el('input', { maxlength: 120, required: '' });
  name.value = draft.title;
  name.addEventListener('input', () => { draft.title = name.value; });
  const choices = el('select', { 'aria-label': 'Workout plan' }, el('option', { value: '' }, 'Choose a workout plan'),
    ...plans.map(({ title, path }) => el('option', { value: path, title: path }, title)));
  choices.value = draft.planPath;
  const addPlan = button('Add plan', () => {
    if (!choices.value) return;
    draft.items.push({ kind: 'plan', path: choices.value });
    void render();
  }, { disabled: !choices.value || busy });
  choices.addEventListener('change', () => {
    draft.planPath = choices.value;
    addPlan.disabled = !choices.value || busy;
  });
  const rows = el('ol', { class: 'plan-list' }, ...draft.items.map((item, index) => {
    const label = item.kind === 'plan' ? plans.find(({ path }) => path === item.path)?.title ?? item.path : 'Rest day';
    const move = (direction: -1 | 1) => {
      const target = index + direction;
      [draft.items[index], draft.items[target]] = [draft.items[target], draft.items[index]];
      void render();
    };
    const note = item.kind === 'rest' ? el('input', { 'aria-label': `Rest day note for item ${index + 1}`, maxlength: 500, placeholder: 'Optional note' }) : undefined;
    if (item.kind === 'rest' && note) {
      note.value = item.note ?? '';
      note.addEventListener('input', () => { item.note = note.value; });
    }
    return el('li', { class: 'plan-section' }, el('p', {}, label), note, el('div', { class: 'plan-controls' },
      button('Move up', () => move(-1), { label: `Move item ${index + 1} up`, disabled: busy || index === 0 }),
      button('Move down', () => move(1), { label: `Move item ${index + 1} down`, disabled: busy || index + 1 === draft.items.length }),
      button('Remove', () => { draft.items.splice(index, 1); void render(); }, { label: `Remove item ${index + 1}`, disabled: busy })));
  }));
  const submit = el('button', { type: 'submit', class: 'primary' }, 'Save split');
  submit.disabled = busy || !draft.items.some(({ kind }) => kind === 'plan');
  const form = el('form', { class: 'entry-form' }, el('h2', {}, 'Create split'), el('label', {}, 'Split name', name),
    el('div', { class: 'plan-controls' }, choices, addPlan, button('Add rest day', () => {
      draft.items.push({ kind: 'rest' });
      void render();
    }, { disabled: busy })), rows,
    error ? el('p', { class: 'warning', role: 'alert' }, error) : undefined,
    el('div', { class: 'plan-controls' }, submit, button('Cancel', cancel)));
  form.addEventListener('submit', (event) => { event.preventDefault(); if (form.reportValidity() && !busy) void save(); });
  return form;
}

export function renderSplitMenu(
  { el, button }: Controls, snapshot: SplitSnapshot, busy: boolean, error: string, create: Action,
  activate: (note: SplitNote) => Promise<void>, reset: Action,
): HTMLElement {
  return el('section', { class: 'plan-section', 'aria-label': 'Training splits' }, el('h2', {}, 'Training splits'),
    button('Create split', create, { disabled: busy }),
    ...snapshot.notes.map((note) => el('div', { class: 'plan-section' },
      el('h3', {}, note.title),
      el('ol', {}, ...note.items.map((item) => el('li', {}, item.kind === 'plan' ? item.plan.title : item.note ? `Rest day · ${item.note}` : 'Rest day'))),
      note.issue ? el('p', { class: 'warning', role: 'alert' }, note.issue) : undefined,
      note.path === snapshot.state?.path
        ? el('div', { class: 'plan-controls' }, el('span', {}, 'Active'), button('Reset split', reset, { disabled: busy || Boolean(note.issue) }))
        : button('Activate', () => activate(note), { disabled: busy || Boolean(note.issue || snapshot.issue), label: `Activate ${note.title}` }))),
    error || snapshot.issue ? el('p', { class: 'warning', role: 'alert' }, error || snapshot.issue) : undefined);
}

export function renderSplitCard(
  { el, button }: Controls, current: SplitView, busy: boolean, error: string, displayDay: (date: string) => string,
  actions: { start: Action; skip: Action; view: Action; stop: Action; exercise?: Action; done?: Action },
) {
  const card = el('aside', { class: 'plan-banner', 'aria-label': 'Training split' });
  const add = (title: string, detail?: string, ...controls: HTMLElement[]) => {
    card.append(el('div', {}, el('h2', {}, title), detail ? el('p', { class: 'secondary' }, detail) : undefined), ...controls);
  };
  if (current.kind === 'unavailable') add('Training split', current.issue);
  if (current.kind === 'complete') add(`${current.title} complete`, current.next && `Next session: ${current.next}`);
  if (current.kind === 'rest') {
    add('Rest day', [current.note, `${current.next.title} is next on ${displayDay(current.next.date)}`].filter(Boolean).join(' · '),
      button('Skip Rest', actions.skip, { disabled: busy }));
  }
  if (current.kind === 'plan' && !current.attempt) {
    add(`Up next · ${current.plan.title}`, undefined, button('Start', actions.start, { className: 'primary', disabled: busy }),
      button('Skip', actions.skip, { disabled: busy }));
  }
  if (current.kind === 'plan' && current.attempt) {
    add(`In progress · ${current.plan.title}`, undefined, button('View plan', actions.view, { disabled: busy }),
      ...(actions.exercise ? [button('Start', actions.exercise, { className: 'primary', disabled: busy })] : []),
      ...(actions.done ? [button('Done', actions.done, { className: 'plan-done', disabled: busy })] : []),
      button('Stop plan', actions.stop, { disabled: busy }), button('Skip', actions.skip, { disabled: busy }));
  }
  if (error) card.append(el('p', { role: 'alert', class: 'warning' }, error));
  return card;
}
