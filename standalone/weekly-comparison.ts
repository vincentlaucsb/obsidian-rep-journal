import type { WeeklyVolume } from '../src/analytics.ts';
import type { WeightUnit } from '../src/model.ts';
import type { CreateJournalElement } from './app.ts';

const weeklyTotalFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const weekOptionFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

export function formatWeeklyTotal(value: number): string {
  return weeklyTotalFormat.format(value);
}

export function mountWeeklyComparison(
  plot: HTMLElement, svg: SVGSVGElement, weeks: readonly WeeklyVolume[], unit: WeightUnit,
  createElement: CreateJournalElement, selectedDate: string | undefined, onSelect: (date: string) => void,
): void {
  const regions = new Map([...svg.querySelectorAll<SVGRectElement>('.bar-category-region')]
    .map(region => [region.dataset.categoryKey, region]));
  const targets = weeks.map(({ date }) => {
    const region = regions.get(date);
    if (!region) throw new Error(`Weekly chart is missing the region for ${date}`);
    return region;
  });
  const picker = createElement('select');

  picker.setAttribute('data-weekly-focus', 'week-picker');
  const readout = createElement('div');
  readout.className = 'weekly-volume-readout';
  readout.setAttribute('role', 'status');
  const reps = createElement('span');
  reps.className = 'weekly-volume-reps';
  const weight = createElement('span');
  weight.className = 'weekly-volume-weight';
  readout.append(reps, ' ', weight);

  const controls = createElement('div');
  controls.className = 'weekly-volume-controls';
  const label = createElement('label');
  label.className = 'weekly-volume-week-picker';
  label.append('Week of', picker);
  controls.append(label, readout);

  function select(index: number) {
    const week = weeks[index];
    targets.forEach((target, targetIndex) => {
      target.setAttribute('tabindex', targetIndex === index ? '0' : '-1');
      target.setAttribute('aria-pressed', String(targetIndex === index));
    });
    picker.value = week.date;
    reps.textContent = `${formatWeeklyTotal(week.reps)} reps`;
    weight.textContent = `${formatWeeklyTotal(week.weight)} ${unit} total weight lifted`;
  }

  function choose(index: number) {
    select(index);
    onSelect(weeks[index].date);
  }

  weeks.forEach((week, index) => {
    const option = createElement('option');
    option.value = week.date;
    option.textContent = weekOptionFormat.format(Date.parse(week.date));
    picker.append(option);

    const target = targets[index];
    const description = `Week of ${week.date} · ${formatWeeklyTotal(week.reps)} reps · ${formatWeeklyTotal(week.weight)} ${unit} total weight lifted`;
    target.removeAttribute('aria-hidden');
    target.setAttribute('role', 'button');
    target.setAttribute('aria-label', description);
    target.setAttribute('data-week', week.date);
    target.setAttribute('data-weekly-focus', 'category');
    const title = target.ownerDocument.createElementNS(target.namespaceURI, 'title');
    title.textContent = description;
    target.append(title);
    target.addEventListener('click', () => choose(index));
    target.addEventListener('keydown', event => {
      const destinations: Record<string, number> = {
        ArrowLeft: Math.max(0, index - 1), ArrowRight: Math.min(weeks.length - 1, index + 1),
        Home: 0, End: weeks.length - 1, Enter: index, ' ': index,
      };
      if (!Object.prototype.hasOwnProperty.call(destinations, event.key)) return;
      event.preventDefault();
      const next = destinations[event.key];
      choose(next);
      targets[next].focus();
    });
  });
  picker.addEventListener('change', () => {
    const index = weeks.findIndex(week => week.date === picker.value);
    if (index >= 0) choose(index);
  });
  const selected = weeks.findIndex(({ date }) => date === selectedDate);
  select(selected >= 0 ? selected : weeks.length - 1);
  plot.replaceChildren(svg, controls);
}
