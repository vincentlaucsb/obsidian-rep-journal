import { strengthChartOptions, strengthChartRange } from '../standalone/strength-chart.ts';
import { weeklyChartOptions, type WeeklyVolumeMetric } from '../standalone/weekly-volume-chart.ts';
import { weeklyVolume } from './analytics.ts';
import { localDate } from './model.ts';
import { drawObsidianStrengthChart, drawObsidianWeeklyVolumeChart } from './obsidian-strength-chart.ts';
import type { ProgressSvgRequest } from './progress-cli.ts';

const weeklyMetrics = {
  'weekly-sets': 'sets', 'weekly-reps': 'reps', 'weekly-weight': 'weight', 'weekly-comparison': 'comparison',
} as const;
const names: Record<WeeklyVolumeMetric, string> = {
  sets: 'Weekly sets', reps: 'Weekly reps', weight: 'Weekly total weight lifted', comparison: 'Weekly reps and total weight lifted',
};
const svgNamespace = 'http://www.w3.org/2000/svg';

export async function renderProgressSvg(document: Document, { name, chart, history, since, range }: ProgressSvgRequest): Promise<string> {
  const width = 720;
  const host = createDiv();
  let svg: SVGSVGElement;
  let title: string;
  if (chart === 'strength') {
    const trend = history.trend.filter(point => !since || point.date >= since);
    const today = localDate();
    const year = strengthChartRange(trend, today, '1Y');
    const period = strengthChartRange(trend, today, range ?? (since || year.points.at(-1) !== trend.at(-1) ? 'Max' : '1Y'));
    if (!period.points.length) throw new Error('No strength data in the requested range.');
    title = `${name} — Estimated 1RM (${history.unit})`;
    svg = await drawObsidianStrengthChart(host, { ...strengthChartOptions(period.points, period.start, period.end, history.unit, width), title });
  } else {
    const metric = weeklyMetrics[chart];
    const weeks = weeklyVolume(history.sessions.filter(session => !since || session.date >= since), history.unit);
    if (!weeks.length) throw new Error('No weekly volume data in the requested range.');
    if (metric === 'comparison' && !weeks.some(week => week.weight > 0)) throw new Error('The comparison needs recorded weight.');
    title = `${name} — ${names[metric]}`;
    svg = await drawObsidianWeeklyVolumeChart(host, { ...weeklyChartOptions(metric, weeks, history.unit, width), title });
    if (metric === 'comparison') svg.classList.add('weekly-volume-comparison');
    const description = document.createElementNS(svgNamespace, 'desc');
    description.textContent = weeks.map(week => {
      if (metric === 'comparison') return `${week.date}: ${week.reps} reps, ${week.weight} ${history.unit} total weight lifted`;
      return `${week.date}: ${week[metric]} ${metric === 'weight' ? history.unit : metric}`;
    }).join('. ');
    svg.prepend(description);
  }
  // Resolve the same theme rules as Progress, even when its view is closed. Strip
  // the renderer's inline stylesheet before connecting the SVG under Obsidian's CSP.
  svg.querySelectorAll('style').forEach(style => style.remove());
  const context = document.body.createDiv({ cls: 'rep-journal-modern-view' });
  context.hidden = true;
  try {
    const app = context.createDiv({ cls: 'rep-journal-modern' });
    const section = app.createDiv({ cls: chart === 'strength' ? 'strength-chart' : 'weekly-volume-chart' });
    section.createDiv({ cls: chart === 'strength' ? 'strength-chart-plot' : 'weekly-volume-plot' }).append(svg);
    const result = svg.cloneNode(true) as SVGSVGElement;
    const selector = 'path, line, rect, text, use, circle, polyline, polygon';
    const copies = result.querySelectorAll(selector);
    for (const [index, element] of Array.from(svg.querySelectorAll(selector)).entries()) {
      // A symbol's fill is inherited from its individual <use> elements.
      if (element.closest('defs')) continue;
      const style = document.defaultView!.getComputedStyle(element);
      for (const prop of ['fill', 'stroke', 'stroke-width', 'fill-opacity', 'stroke-opacity', 'stroke-dasharray', 'opacity']) {
        copies[index].setAttribute(prop, style.getPropertyValue(prop));
      }
      if (element.localName === 'text') {
        for (const prop of ['font-size', 'font-family', 'font-weight', 'text-anchor']) {
          copies[index].setAttribute(prop, style.getPropertyValue(prop));
        }
      }
    }
    result.querySelectorAll('.bar-category-region').forEach(region => region.remove());
    result.setAttribute('role', 'img');
    result.setAttribute('aria-label', title);
    const box = svg.viewBox.baseVal;
    const paper = document.createElementNS(svgNamespace, 'rect');
    for (const [key, value] of Object.entries({ x: box.x, y: box.y, width: box.width, height: box.height })) {
      paper.setAttribute(key, String(value));
    }
    paper.setAttribute('fill', document.defaultView!.getComputedStyle(app).backgroundColor);
    result.prepend(paper);
    result.setAttribute('width', String(width));
    result.setAttribute('height', String(Math.round(width * box.height / box.width)));
    return new XMLSerializer().serializeToString(result);
  } finally {
    context.remove();
  }
}

