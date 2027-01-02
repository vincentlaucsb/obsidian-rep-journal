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
  const store = await openDemo(session ? undefined : window.localStorage);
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
  const mounted = mountJournal(journal, adapter, tag => document.createElement(tag));
  tryPlan(demo, mounted);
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

try { await start(); }
catch {
  blocked.oncancel = event => event.preventDefault();
  blocked.showModal();
  document.querySelector('#session')!.addEventListener('click', () => { blocked.close(); void start(true); });
}
