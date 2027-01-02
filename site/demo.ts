import { apply, isSupported } from '@oddbird/popover-polyfill/fn';
import { barChart, lineChart, pieChart } from 'svgplot-wasm/embedded';
import { mountJournal } from '../standalone/app.ts';
import { demoAdapter } from './vault.ts';
import { seed } from './seed.ts';

const { adapter } = demoAdapter(await seed(), {
  enablePopover: async () => { if (!isSupported()) apply(); },
  drawStrengthChart: lineChart, drawWeeklyVolumeChart: barChart, drawWeeklyCardio: pieChart,
}, async () => undefined);
mountJournal(document.querySelector<HTMLElement>('#journal')!, adapter, tag => document.createElement(tag));
