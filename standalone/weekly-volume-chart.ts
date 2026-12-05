import { dateAxis, type BarChartOptions } from 'svgplot-wasm';
import type { WeeklyVolume } from '../src/analytics.ts';
import type { WeightUnit } from '../src/model.ts';
import type { CreateJournalElement } from './app.ts';
import { formatWeeklyTotal, mountWeeklyComparison } from './weekly-comparison.ts';

const metrics = { sets: 'Sets', reps: 'Reps', weight: 'Total weight lifted' } as const;
type VolumeMetric = keyof typeof metrics;
export type WeeklyVolumeMetric = 'comparison' | VolumeMetric;
const weekLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

export function weeklyChartOptions(mode: WeeklyVolumeMetric, weeks: readonly WeeklyVolume[], unit: WeightUnit, width: number): BarChartOptions {
  if (mode === 'comparison') {
    const ticks = Math.min(weeks.length, Math.max(3, Math.floor((width - 100) / 62)));
    return {
      width, height: 250, layout: 'grouped', legend: false,
      axes: {
        bottom: dateAxis({ label: 'Week starting Monday', ticks }),
        left: { label: 'Reps', tickMode: 'integer', ticks: 5 },
        right: { label: `Total weight lifted (${unit})`, ticks: 5 },
      },
      series: [
        { label: 'Reps', data: weeks.map(({ date, reps }) => [date, reps] as const) },
        { label: 'Total weight lifted', yAxis: 'right', data: weeks.map(({ date, weight }) => [date, weight] as const) },
      ],
    };
  }
  const labelStep = Math.max(1, Math.ceil(weeks.length * 62 / (width - 72)));
  return {
    width, height: 220, xLabel: 'Week starting Monday',
    data: weeks.map((week, index) => ({
      label: (weeks.length - 1 - index) % labelStep === 0 ? weekLabel.format(Date.parse(week.date)) : '',
      value: week[mode],
    })),
    yLabel: mode === 'weight' ? unit : metrics[mode],
    yTickMode: mode === 'weight' ? 'auto' : 'integer',
  };
}

function describeMetric(svg: SVGSVGElement, mode: VolumeMetric, weeks: readonly WeeklyVolume[], unit: WeightUnit): void {
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Weekly ${metrics[mode].toLowerCase()}${mode === 'weight' ? ` in ${unit}` : ''}`);
  const describeWeek = (week: WeeklyVolume) =>
    `Week of ${week.date}: ${formatWeeklyTotal(week[mode])}${mode === 'weight' ? ` ${unit}` : ''}`;
  const description = svg.ownerDocument.createElementNS(svg.namespaceURI, 'desc');
  description.textContent = weeks.map(describeWeek).join('. ');
  svg.prepend(description);
  svg.querySelectorAll('.bar').forEach((bar, index) => {
    const title = svg.ownerDocument.createElementNS(svg.namespaceURI, 'title');
    title.textContent = describeWeek(weeks[index]);
    bar.append(title);
  });
}

export function mountWeeklyVolumeChart(
  section: HTMLElement, weeks: readonly WeeklyVolume[], unit: WeightUnit,
  drawChart: (host: HTMLElement, options: BarChartOptions) => Promise<SVGSVGElement>,
  createElement: CreateJournalElement,
  initialMetric: WeeklyVolumeMetric | undefined, onMetricChange: (metric: WeeklyVolumeMetric) => void,
  initialWeek: string | undefined, onWeekChange: (date: string) => void,
): () => void {
  const picker = createElement('select');
  picker.setAttribute('aria-label', 'Weekly volume metric');
  const hasWeight = weeks.some(({ weight }) => weight > 0);
  const choices = hasWeight ? { comparison: 'Reps and total weight lifted', ...metrics } : metrics;
  for (const [value, label] of Object.entries(choices)) {
    const option = createElement('option');
    option.value = value;
    option.textContent = label;
    picker.append(option);
  }
  picker.value = initialMetric && Object.prototype.hasOwnProperty.call(choices, initialMetric) ? initialMetric : hasWeight ? 'comparison' : 'sets';
  const plot = createElement('div');
  plot.className = 'weekly-volume-plot';
  const status = createElement('p');
  status.className = 'secondary';
  status.setAttribute('role', 'status');
  section.append(picker, plot, status);

  let mounted = true;
  let width = 0;
  let pending = 0;
  let selectedWeek = initialWeek;

  async function render() {
    const nextWidth = Math.round(section.getBoundingClientRect().width);
    if (!mounted || !section.isConnected || !nextWidth || nextWidth === width) return;
    width = nextWidth;
    const version = ++pending;
    const mode = picker.value as WeeklyVolumeMetric;
    status.hidden = plot.hasChildNodes();
    status.textContent = 'Loading chart…';
    try {
      const svg = await drawChart(createElement('div'), weeklyChartOptions(mode, weeks, unit, Math.max(260, width)));
      if (!mounted || version !== pending || !section.isConnected) return;
      // Remove svgplot's stylesheet before inserting the SVG under the host's CSP.
      svg.querySelectorAll('style').forEach(style => style.remove());
      const active = section.ownerDocument.activeElement;
      const focus = plot.contains(active) ? active?.getAttribute('data-weekly-focus') : null;
      if (mode === 'comparison') {
        svg.setAttribute('role', 'group');
        svg.classList.add('weekly-volume-comparison');
        svg.setAttribute('aria-label', `Weekly reps and total weight lifted in ${unit}`);
        mountWeeklyComparison(plot, svg, weeks, unit, createElement, selectedWeek, date => {
          selectedWeek = date;
          onWeekChange(date);
        });
        if (focus) {
          const target = plot.querySelector<HTMLElement | SVGElement>(`[data-weekly-focus="${focus}"]:not([tabindex="-1"])`);
          target?.focus({ preventScroll: true });
        }
      } else {
        describeMetric(svg, mode, weeks, unit);
        plot.replaceChildren(svg);
      }
      status.hidden = true;
    } catch {
      if (!mounted || version !== pending || !section.isConnected) return;
      plot.replaceChildren();
      status.hidden = false;
      status.textContent = 'Weekly volume chart unavailable.';
    }
  }

  picker.addEventListener('change', () => {
    onMetricChange(picker.value as WeeklyVolumeMetric);
    width = 0;
    plot.replaceChildren();
    void render();
  });
  const ResizeObserver = section.ownerDocument.defaultView?.ResizeObserver;
  const observer = ResizeObserver && new ResizeObserver(() => { void render(); });
  observer?.observe(section);
  void render();
  return () => {
    mounted = false;
    observer?.disconnect();
  };
}
