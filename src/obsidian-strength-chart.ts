import { barChart, lineChart, pieChart } from 'svgplot-wasm/embedded';
import type { JournalAdapter } from '../standalone/app.ts';

export const drawObsidianStrengthChart: NonNullable<JournalAdapter['drawStrengthChart']> = lineChart;
export const drawObsidianWeeklyCardio: NonNullable<JournalAdapter['drawWeeklyCardio']> = pieChart;
export const drawObsidianWeeklyVolumeChart: NonNullable<JournalAdapter['drawWeeklyVolumeChart']> = barChart;
