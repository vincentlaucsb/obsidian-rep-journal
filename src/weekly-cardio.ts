import { starterExercises } from './catalog.ts';
import { isDate, nameKey, type Exercise, type LedgerData, type Workout, type ZoneSeconds } from './model.ts';

export interface WeeklyCardioSummary {
  week: string;
  weeks: string[];
  workouts: number;
  workoutDays: number;
  sets: number;
  cardioSessions: number;
  zoneSessions: number;
  zoneSeconds: ZoneSeconds;
  moderateMinutes: number | null;
  vigorousMinutes: number | null;
  intensityMinutes: number | null;
  intensitySessions: number;
}

function monday(day: string): string {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
}

export function weeklyCardio(
  workouts: readonly Workout[], today: string, week?: string, exercises: readonly Exercise[] = [],
): WeeklyCardioSummary {
  if (!isDate(today) || (week !== undefined && !isDate(week))) throw new Error('Enter a valid week date.');
  const activities = new Map<string, boolean>();
  for (const exercise of [...starterExercises(exercises), ...exercises]) {
    const tags = exercise.tags.filter(tag => tag.group === 'activity');
    if (tags.length) activities.set(exercise.id, tags.some(tag => nameKey(tag.name) === 'cardio'));
  }
  const selected = monday(week ?? today);
  const weeks = new Set([monday(today), selected]);
  const days = new Set<string>();
  const summary: WeeklyCardioSummary = {
    week: selected, weeks: [], workouts: 0, workoutDays: 0, sets: 0, cardioSessions: 0, zoneSessions: 0,
    zoneSeconds: [null, null, null, null, null], moderateMinutes: null, vigorousMinutes: null,
    intensityMinutes: null, intensitySessions: 0,
  };
  for (const workout of workouts) {
    if (!workout.sets.length) continue;
    const start = monday(workout.date);
    weeks.add(start);
    if (selected !== start) continue;
    days.add(workout.date);
    summary.workouts++;
    summary.sets += workout.sets.length;
    let hasCardio = false;
    let hasZones = false;
    let hasIntensity = false;
    for (const set of workout.sets) {
      const cardio = set.cardio;
      const inferredCardio = Boolean(set.distance) || (set.durationSeconds !== undefined && !set.load && set.reps === undefined);
      if (cardio || (activities.get(set.exerciseId) ?? inferredCardio)) hasCardio = true;
      if (!cardio) continue;
      if (cardio.zoneSeconds) {
        hasZones = true;
        cardio.zoneSeconds.forEach((seconds, i) => {
          if (seconds !== null) summary.zoneSeconds[i] = (summary.zoneSeconds[i] ?? 0) + seconds;
        });
      }
      if (cardio.moderateMinutes !== undefined && cardio.vigorousMinutes !== undefined) {
        hasIntensity = true;
        summary.moderateMinutes = (summary.moderateMinutes ?? 0) + cardio.moderateMinutes;
        summary.vigorousMinutes = (summary.vigorousMinutes ?? 0) + cardio.vigorousMinutes;
      }
    }
    if (hasCardio) summary.cardioSessions++;
    if (hasZones) summary.zoneSessions++;
    if (hasIntensity) summary.intensitySessions++;
  }
  if (summary.moderateMinutes !== null && summary.vigorousMinutes !== null) {
    summary.intensityMinutes = summary.moderateMinutes + 2 * summary.vigorousMinutes;
  }
  summary.weeks = [...weeks].sort().reverse();
  summary.workoutDays = days.size;
  return summary;
}

export type WeeklyCardioReport = WeeklyCardioSummary & { vaultIssues: number };

// Today's card has no week picker. Only visit the seven indexed days it summarizes.
export function currentWeekReport(
  ledger: Pick<LedgerData, 'exercises' | 'issues'>, today: string, onDay: (date: string) => readonly Workout[],
): WeeklyCardioReport {
  const day = new Date(monday(today));
  const workouts: Workout[] = [];
  for (let i = 0; i < 7; i++) {
    workouts.push(...onDay(day.toISOString().slice(0, 10)));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return { ...weeklyCardio(workouts, today, undefined, ledger.exercises), vaultIssues: ledger.issues.length };
}

export function weeklyCardioReport(ledger: LedgerData, today: string, week?: string): WeeklyCardioReport {
  return {
    ...weeklyCardio(ledger.workouts.map(({ workout }) => workout), today, week, ledger.exercises),
    vaultIssues: ledger.issues.length,
  };
}
