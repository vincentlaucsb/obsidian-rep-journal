import sample from '../authoring/examples/Press.md';
import { maxPlanBytes, type PlanNote } from '../src/journal-workflow.ts';
import type { MountedJournal } from '../standalone/app.ts';
import type { demoAdapter } from './vault.ts';

export function tryPlan(demo: ReturnType<typeof demoAdapter>, mounted: MountedJournal) {
  const dialog = document.querySelector<HTMLDialogElement>('#try-plan')!;
  const input = dialog.querySelector('textarea')!;
  const file = dialog.querySelector('input')!;
  const load = dialog.querySelector<HTMLButtonElement>('#sample')!;
  const save = dialog.querySelector<HTMLButtonElement>('#save')!;
  const begin = dialog.querySelector<HTMLButtonElement>('#start')!;
  const cancel = dialog.querySelector<HTMLButtonElement>('#cancel')!;
  const download = dialog.querySelector<HTMLAnchorElement>('#download')!;
  const preview = dialog.querySelector<HTMLElement>('#preview')!;
  const status = dialog.querySelector<HTMLElement>('[role=status]')!;
  let version = 0;
  let saved: PlanNote | undefined;
  let saving = false;

  function clear() {
    version++;
    if (download.href) URL.revokeObjectURL(download.href);
    download.removeAttribute('href');
    download.hidden = true;
    preview.textContent = '';
    status.textContent = '';
    save.disabled = true;
  }

  function check() {
    clear();
    if (!input.value.trim()) return;
    const request = version;
    const text = input.value;
    void demo.preview(text).then(({ plan, note }) => {
      if (request !== version) return;
      const lines = [note.title, plan.notes];
      for (const section of plan.sections) {
        lines.push(section.name + (section.superset ? ' · Superset' : ''), section.notes);
        for (const e of section.exercises) lines.push('• ' + e.name + ' — ' + (e.notes || 'No target specified'));
      }
      preview.textContent = lines.filter(Boolean).join('\n');
      download.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
      download.download = note.path.split('/').pop()!;
      download.hidden = false;
      status.textContent = 'Save as ' + download.download + ' in Plans. Targets are instructions only.';
      save.disabled = false;
    }, error => { if (request === version) status.textContent = String(error); });
  }

  input.oninput = check;
  load.onclick = () => { input.value = sample; check(); };
  file.onchange = () => {
    const selected = file.files?.[0];
    if (!selected) return;
    file.value = '';
    clear();
    input.value = '';
    if (!/\.md$/i.test(selected.name) || selected.size > maxPlanBytes) {
      status.textContent = 'Choose a Markdown (.md) file up to 524,288 bytes.';
      return;
    }
    const request = version;
    void selected.text().then(text => {
      if (request !== version) return;
      input.value = text;
      check();
    }, () => { if (request === version) status.textContent = 'Could not read the file. Paste the plan instead.'; });
  };
  function lock(locked: boolean) {
    input.readOnly = locked;
    file.disabled = load.disabled = save.disabled = locked;
  }
  save.onclick = () => {
    saving = cancel.disabled = true;
    lock(true);
    void demo.savePlan(input.value).then(note => {
      saved = note;
      status.textContent = 'Saved in the demo as ' + note.path;
      save.hidden = true;
      begin.hidden = false;
      begin.focus();
      cancel.textContent = 'Close';
    }, error => { lock(false); status.textContent = String(error); })
      .finally(() => { saving = cancel.disabled = false; });
  };
  begin.onclick = () => {
    const note = saved;
    if (!note) return;
    dialog.close();
    void mounted.showToday().then(() => mounted.openPlan(note, true));
  };
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => {
    clear();
    if (location.hash === '#try-plan') history.replaceState(null, '', location.pathname);
  };
  function open() {
    saved = undefined;
    lock(false);
    clear();
    input.value = '';
    cancel.textContent = 'Cancel';
    begin.hidden = true;
    save.hidden = false;
    dialog.showModal();
  }
  document.querySelector('#try-button')!.addEventListener('click', open);
  if (location.hash === '#try-plan') open();
}
