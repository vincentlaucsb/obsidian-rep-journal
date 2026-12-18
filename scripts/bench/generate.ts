import type { ExerciseNote, LedgerData, WorkoutSet } from '../../src/model.ts';

// Stable across Node and browser runs. Use separate namespaces for each ID type.
function id(kind: number, n: number): string {
  return `0000000${kind}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

export function generate(count: number, dominant = false, seed = 240229): LedgerData {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Expected a positive set count.');
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const exercises = Array.from({ length: 96 }, (_, i): ExerciseNote => {
    const name = ['Bench Press', 'Back Squat', 'Deadlift', 'Run', 'Pull-up', 'Dip', 'Assisted Dip'][i] ?? `Accessory ${i}`;
    return {
      id: id(1, i), name, aliases: [`Former, "${name}"`], path: `Rep Journal/Exercises/${name}.md`,
      equipment: '', archived: i >= 90, tags: [{ group: 'activity', name: i === 3 ? 'Cardio' : 'Strength' }],
      unit: 'lb', loadMode: i === 4 ? 'bodyweight' : i === 5 ? 'added' : i === 6 ? 'assistance' : 'weight',
      measurements: i === 3 ? ['time', 'distance', 'elevationGain'] : i === 4 ? ['reps'] : ['weight', 'reps'],
    };
  });
  const workouts: LedgerData['workouts'] = [];
  let n = 0;
  for (let session = 0; n < count; session++) {
    const second = session % 9 === 1;
    const day = Math.floor((session - Number(second)) * Math.max(1.5, 18000 / count));
    const start = Date.UTC(2004, 0, 1 + day, second ? 18 : 9);
    const createdAt = new Date(start).toISOString();
    const date = createdAt.slice(0, 10);
    const sets: WorkoutSet[] = [];
    const size = session % 43 === 9 ? 0 : Math.min(count - n, 11 + Math.floor(random() * 19));
    let index = 0;
    for (let j = 0; j < size; j++, n++) {
      if (j % 4 === 0) {
        const roll = random();
        index = dominant && random() < 0.9 ? 0 : roll < 0.55 ? Math.floor(roll * 13) : 7 + Math.floor(random() * 89);
      }
      const exercise = exercises[index];
      const set: WorkoutSet = {
        id: id(3, n), exerciseId: exercise.id, exerciseName: session % 7 ? exercise.name : exercise.aliases[0],
        warmup: j === 0 && index !== 3,
      };
      if (n % 3) set.loggedAt = new Date(start + j * 120000).toISOString();
      if (index === 3) {
        set.durationSeconds = 600 + n % 3600;
        set.distance = { value: 1.23 + n % 10, unit: n % 2 ? 'mi' : 'km' };
        if (n % 3) set.elevationGain = { value: n % 200, unit: n % 2 ? 'ft' : 'm' };
        if (n % 4) set.cardio = { zoneSeconds: [0, null, 43, 17, n % 60], moderateMinutes: 2.5, vigorousMinutes: n % 9 };
      } else {
        set.reps = 1 + Math.floor(random() * 12);
        set.load = exercise.loadMode === 'bodyweight' ? { mode: 'bodyweight' } :
          { mode: exercise.loadMode, value: 5 + Math.floor(random() * 50) * 2.5, unit: n % 4 ? 'lb' : 'kg' };
      }
      sets.push(set);
    }
    workouts.push({
      path: `Rep Journal/Workouts/${date.slice(0, 4)}/${date}${second ? '-2' : ''}.json`,
      workout: { schemaVersion: sets.some(set => set.durationSeconds) ? 2 : 1, id: id(2, session), date, createdAt,
        notes: session % 5 ? '' : `Session ${session}, "steady"\n重い 🏋️`, sets },
    });
  }
  return { exercises, workouts, issues: [] };
}
