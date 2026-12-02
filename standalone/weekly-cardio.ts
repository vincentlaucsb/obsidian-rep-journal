import type { PieChartOptions } from 'svgplot-wasm';
import type { WeeklyCardioReport } from '../src/weekly-cardio.ts';
import type { CreateJournalElement } from './app.ts';

const zoneColors = ['#8596a3', '#3f9c99', '#d1ac52', '#d58051', '#bd616d'];
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const percentFormat = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const minutes = (value: number) => `${numberFormat.format(value)} min`;
const weekLabel = (week: string) => dateFormat.format(new Date(`${week}T00:00:00Z`));

export type DrawWeeklyCardio = (host: HTMLElement, options: PieChartOptions) => Promise<SVGSVGElement>;

export function createWeeklySummary(createElement: CreateJournalElement) {
  function el<Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag, options: Record<string, string> = {}, ...children: Array<Node | string>
  ): HTMLElementTagNameMap[Tag] {
    const element = createElement(tag);
    for (const [name, value] of Object.entries(options)) element.setAttribute(name, value);
    element.append(...children);
    return element;
  }

  function partialWarning() {
    return el('p', { class: 'warning', role: 'status' }, 'Totals are partial because some vault records could not be read.');
  }

  function snapshot(summary: WeeklyCardioReport, open: HTMLButtonElement) {
    const zoneTotal = summary.zoneSeconds.reduce<number>((total, seconds) => total + (seconds ?? 0), 0);
    const details = [
      summary.zoneSessions ? `${minutes(zoneTotal / 60)} in zones` : undefined,
      summary.intensityMinutes !== null ? `${minutes(summary.intensityMinutes)} intensity credit` : undefined,
    ].filter(Boolean).join(' · ');
    const snapshot = el('section', { class: 'weekly-cardio-snapshot', 'aria-label': 'This week' },
      el('div', {}, el('h2', {}, 'This week'),
        el('p', { class: 'secondary' }, details || `${summary.workouts} workout${summary.workouts === 1 ? '' : 's'}`)),
      open);
    if (summary.vaultIssues) snapshot.append(partialWarning());
    return snapshot;
  }

  function mount(
    page: HTMLElement, summary: WeeklyCardioReport, onWeek: (week: string) => void, draw?: DrawWeeklyCardio, pendingWeek?: string,
  ): () => void {
    const selector = el('select', { 'aria-label': 'Week starting Monday' },
      ...summary.weeks.map((week) => el('option', { value: week }, weekLabel(week))));
    selector.value = pendingWeek ?? summary.week;
    selector.addEventListener('change', () => onWeek(selector.value));
    page.append(el('label', { class: 'weekly-cardio-week' }, 'Week starting Monday', selector));
    if (pendingWeek) {
      page.append(el('p', { role: 'status' }, 'Loading weekly summary…'));
      return () => {};
    }
    if (summary.vaultIssues) page.append(partialWarning());
    page.append(el('dl', { class: 'weekly-cardio-metrics' },
        ...([['Workout days', summary.workoutDays], ['Workouts', summary.workouts], ['Logged sets', summary.sets]] as const)
          .map(([label, value]) => el('div', {}, el('dt', {}, label), el('dd', {}, String(value))))));
    const card = el('section', { class: 'weekly-cardio-card', 'aria-label': 'Heart-rate zones and intensity' },
      el('h2', {}, 'Time in heart-rate zones'));
    page.append(card);

    const slices = summary.zoneSeconds.map((value, index) => ({ label: `Zone ${index + 1}`, value, color: zoneColors[index] }));
    const total = summary.zoneSeconds.reduce<number>((sum, seconds) => sum + (seconds ?? 0), 0);
    const ring = el('div', { class: 'weekly-cardio-ring' });
    if (total > 0 && draw) card.append(ring);
    else if (!summary.zoneSessions) card.append(el('p', { class: 'secondary' }, 'No heart-rate zone data for this week.'));
    else if (total === 0) card.append(el('p', { class: 'weekly-cardio-zone-total' }, '0 min in zones'));
    else card.append(el('p', { class: 'weekly-cardio-zone-total' }, `${minutes(total / 60)} in zones`));

    if (summary.zoneSessions) {
      card.append(el('ul', { class: 'weekly-cardio-zones', 'aria-label': 'Duration and share of recorded zone time' },
        ...slices.map(({ label, value }, index) => el('li', {},
          el('span', { class: `weekly-cardio-dot zone-${index + 1}`, 'aria-hidden': 'true' }),
          el('span', {}, label),
          el('span', {}, value === null ? 'Not recorded' : minutes(value / 60)),
          el('span', { class: 'secondary' }, value === null || total === 0 ? '' : percentFormat.format(value / total))))));
    }
    if (summary.cardioSessions) card.append(el('p', { class: 'weekly-cardio-coverage secondary' },
      `Zone data for ${summary.zoneSessions} of ${summary.cardioSessions} cardio sessions`));

    const intensity = summary.intensityMinutes;
    card.append(el('section', { class: 'weekly-cardio-intensity', 'aria-label': 'Weekly intensity minutes' },
      el('div', {}, el('h3', {}, 'Weekly intensity minutes'),
        el('strong', {}, intensity === null ? 'Not recorded' : minutes(intensity))),
      ...(intensity !== null && summary.moderateMinutes !== null && summary.vigorousMinutes !== null
        ? [el('p', { class: 'secondary' }, `${numberFormat.format(summary.moderateMinutes)} moderate min + ${numberFormat.format(summary.vigorousMinutes)} vigorous min × 2`),
          el('p', { class: 'weekly-cardio-coverage secondary' },
            `Intensity data for ${summary.intensitySessions} of ${summary.cardioSessions} cardio sessions`)]
        : [])));

    let disposed = false;
    if (total > 0 && draw) {
      // The renderer writes only to this screen's host. A slow draw can finish after it is detached.
      const recordedSlices = slices.flatMap(({ value, ...slice }) =>
        value !== null && value > 0 ? [{ ...slice, value: value / 60 }] : []);
      void draw(ring, {
        slices: recordedSlices,
        width: 192, height: 192, legend: false, innerRadius: 0.69, centerLabel: 'in zones',
        centerTotal: { precision: 1, unit: 'min' },
      }).then((svg) => {
        if (disposed) return;
        svg.setAttribute('aria-label', 'Elapsed time in heart-rate zones');
        // SVG presentation attributes retain the palette under the standalone server's strict CSP.
        svg.querySelectorAll('path.pie-slice').forEach((path, index) => {
          path.setAttribute('fill', recordedSlices[index].color);
        });
      }).catch(() => {
        if (!disposed) ring.replaceWith(el('p', { class: 'weekly-cardio-zone-total' }, `${minutes(total / 60)} in zones`));
      });
    }
    return () => { disposed = true; };
  }
  return { snapshot, mount };
}
