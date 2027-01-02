import { tryPlan } from './try-plan.ts';
import { apply, isSupported } from '@oddbird/popover-polyfill/fn';
import { barChart, lineChart, pieChart } from 'svgplot-wasm/embedded';
import { mountJournal } from '../standalone/app.ts';
import { demoAdapter } from './vault.ts';
import { openDemo } from './storage.ts';

const options = document.querySelector<HTMLDialogElement>('#options')!;
const theme = document.querySelector<HTMLSelectElement>('#theme')!;
const blocked = document.querySelector<HTMLDialogElement>('#blocked')!;
const mode = document.querySelector<HTMLElement>('#mode')!;
const journal = document.querySelector<HTMLElement>('#journal')!;

async function start(session = false) {
  let store;
  try {
    store = await openDemo(session ? undefined : window.localStorage, () => {
      mode.textContent = 'Plan position only saved until reload';
    });
  } catch (error) {
    if (session) throw error;
    blocked.oncancel = event => event.preventDefault();
    blocked.showModal();
    document.querySelector('#session')!.addEventListener('click', () => { blocked.close(); void start(true); });
    return;
  }
  if (session) mode.textContent = 'Session only · lost on reload';
  function applyTheme(value: string) {
    theme.value = value;
    document.body.style.colorScheme = value === 'system' ? 'light dark' : value;
  }
  applyTheme(store.theme);
  const demo = demoAdapter(store.initial, {
    enablePopover: async () => { if (!isSupported()) apply(); },
    drawStrengthChart: lineChart, drawWeeklyVolumeChart: barChart, drawWeeklyCardio: pieChart,
  }, store.commit);
  const { adapter } = demo;
  adapter.planStorage = () => store.positions;
  const saveExport = adapter.saveExport.bind(adapter);
  adapter.saveExport = async format => {
    const path = await saveExport(format);
    const link = document.createElement('a');
    link.download = path.split('/').pop()!;
    link.href = URL.createObjectURL(new Blob([store.readExport(path)], { type: format === 'csv' ? 'text/csv' : 'application/json' }));
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    return path;
  };
  const mounted = mountJournal(journal, adapter, tag => document.createElement(tag));
  tryPlan(demo, mounted);
  const tools = document.querySelector<HTMLElement>('.tools')!;
  new ResizeObserver(() => journal.style.setProperty('--tools-height', tools.offsetHeight + 'px')).observe(tools);
  document.querySelector('#about')!.addEventListener('click', () => options.showModal());
  document.querySelector('#close')!.addEventListener('click', () => options.close());
  const warn = (error: unknown) => { options.querySelector('[role=alert]')!.textContent = String(error); };
  theme.onchange = () => {
    try { store.setTheme(theme.value); applyTheme(theme.value); }
    catch (error) { warn(error); }
  };
  const confirmation = document.querySelector<HTMLElement>('#confirm')!;
  options.onclose = () => { confirmation.hidden = true; };
  document.querySelector('#reset')!.addEventListener('click', () => {
    confirmation.hidden = false;
    confirmation.querySelector('button')!.focus();
  });
  document.querySelector('#replace')!.addEventListener('click', () => {
    void store.reset().then(() => { mounted.dispose(); window.location.reload(); }, warn);
  });
}

await start();
