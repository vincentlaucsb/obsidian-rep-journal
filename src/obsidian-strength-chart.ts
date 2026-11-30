import { barChart, lineChart } from 'svgplot-wasm/embedded';
import type { JournalAdapter } from '../standalone/app.ts';

export const drawObsidianStrengthChart: NonNullable<JournalAdapter['drawStrengthChart']> = lineChart;
export const drawObsidianWeeklyVolumeChart: NonNullable<JournalAdapter['drawWeeklyVolumeChart']> = barChart;
