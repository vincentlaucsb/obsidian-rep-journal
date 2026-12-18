import { compareWorkouts, errorMessage, validateWorkout, type Workout, type WorkoutFile, type WorkoutSet } from './model.ts';
import { csvEngine } from './quail.ts';

const header = [
  'record_v1', 'workout_id', 'path', 'schema_version', 'date', 'created_at', 'notes', 'set_count',
  'set_id', 'exercise_id', 'exercise_name', 'logged_at', 'warmup', 'reps', 'load_mode', 'load_value', 'load_unit',
  'duration_seconds', 'distance_value', 'distance_unit', 'elevation_gain_value', 'elevation_gain_unit',
  'zone_1_seconds', 'zone_2_seconds', 'zone_3_seconds', 'zone_4_seconds', 'zone_5_seconds',
  'moderate_minutes', 'vigorous_minutes',
];

function checkKeys(value: object, fields: readonly string[]) {
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw new Error('Unsupported workout field "' + key + '".');
  }
}

// UTF-8 cannot round-trip isolated UTF-16 surrogate code units in legacy JSON.
// Use the native scan where available, with a fallback for older WebViews.
const wellFormed = (String.prototype as { isWellFormed?: () => boolean }).isWellFormed;
function checkText(text: string) {
  if (wellFormed ? !wellFormed.call(text) : /[\ud800-\udfff]/u.test(text)) throw new Error('Invalid Unicode in workout data.');
}

function checkFields(workout: Workout) {
  checkText(workout.notes);
  for (const set of workout.sets) {
    checkText(set.exerciseName);
    checkKeys(set, ['id', 'exerciseId', 'exerciseName', 'loggedAt', 'reps', 'load', 'durationSeconds', 'distance', 'elevationGain', 'cardio', 'warmup']);
    if (set.load) checkKeys(set.load, set.load.mode === 'bodyweight' ? ['mode'] : ['mode', 'value', 'unit']);
    if (set.distance) checkKeys(set.distance, ['value', 'unit']);
    if (set.elevationGain) checkKeys(set.elevationGain, ['value', 'unit']);
    // The shared model validator already rejects unexpected cardio fields.
  }
}

const workoutKeys = ['schemaVersion', 'id', 'date', 'createdAt', 'notes', 'sets'];

// Legacy readers tolerate extra fields. Never remove one when changing formats.
export function parseLegacyWorkout(text: string): Workout {
  // JSON.parse keeps only the last value for repeated keys. Since it has
  // already validated syntax, each unquoted colon denotes one source key.
  let fields = 0;
  const raw: unknown = JSON.parse(text, function (this: unknown, _key: string, value: unknown) {
    if (value && typeof value === 'object' && !Array.isArray(value)) fields += Object.keys(value).length;
    return value;
  });
  let quoted = false;
  const number = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (quoted && text[i] === '\\') i++;
    else if (!quoted && text[i] === ':') fields--;
    else if (!quoted && (text[i] === '-' || (text[i] >= '0' && text[i] <= '9'))) {
      number.lastIndex = i;
      const token = number.exec(text);
      if (!token) throw new Error('Invalid JSON number.');
      decimal(token[0]);
      i = number.lastIndex - 1;
    }
  }
  if (fields !== 0) throw new Error('Duplicate JSON field in legacy workout.');
  const workout = validateWorkout(raw);
  checkKeys(raw as object, workoutKeys);
  checkFields(workout);
  return workout;
}

function checkPath(path: string) {
  if (!/^(?:\d{4}\/)?[^/\\:\0]+\.json$/.test(path)) throw new Error('Invalid relative workout path.');
  checkText(path);
}

function uniqueness() {
  const paths = new Set<string>();
  const workouts = new Set<string>();
  const sets = new Set<string>();
  return ({ path, workout }: WorkoutFile) => {
    checkPath(path);
    // A generated key from a different month could later be reused by a
    // normal day save, whose read-modify-write touches just that partition.
    const reserved = /^\d{4}\/(\d{4}-\d{2}-\d{2})(?:-day|-\d+)?\.json$/.exec(path);
    if (reserved && reserved[1] !== workout.date) {
      throw new Error('Workout date does not match reserved path ' + path +
        '. Rename the legacy file to a unique non-date name before migrating, or reconcile the CSV path.');
    }
    if (paths.has(path)) throw new Error('Duplicate workout path ' + path);
    if (workouts.has(workout.id)) throw new Error('Duplicate workout ID ' + workout.id);
    paths.add(path);
    workouts.add(workout.id);
    for (const { id } of workout.sets) {
      if (sets.has(id)) throw new Error('Duplicate set ID ' + id);
      sets.add(id);
    }
  };
}

function metadata(kind: 'workout' | 'end', count: number, file?: WorkoutFile) {
  const workout = file?.workout;
  const row = [kind, workout?.id, file?.path, workout?.schemaVersion, workout?.date, workout?.createdAt, workout?.notes, count];
  while (row.length < header.length) row.push('');
  return row;
}

function exactZero(value?: number | null) {
  return Object.is(value, -0) ? '-0' : value;
}

export function workoutRows(files: readonly WorkoutFile[]) {
  const rows: (string | number | null | undefined)[][] = [header];
  const unique = uniqueness();
  let total = 0;
  for (const file of [...files].sort((a, b) => compareWorkouts(a.workout, b.workout))) {
    const { workout } = file;
    validateWorkout(workout);
    checkKeys(workout, workoutKeys);
    checkFields(workout);
    unique(file);
    rows.push(metadata('workout', workout.sets.length, file));
    total += workout.sets.length;
    for (const set of workout.sets) {
      const { load, distance, elevationGain, cardio } = set;
      const weight = load?.mode === 'bodyweight' ? undefined : load;
      const zones = cardio?.zoneSeconds;
      rows.push([
        'set', workout.id, '', '', '', '', '', '',
        set.id, set.exerciseId, set.exerciseName, set.loggedAt, Number(set.warmup), set.reps, load?.mode, exactZero(weight?.value), weight?.unit,
        set.durationSeconds, distance?.value, distance?.unit, exactZero(elevationGain?.value), elevationGain?.unit,
        exactZero(zones?.[0]), exactZero(zones?.[1]), exactZero(zones?.[2]), exactZero(zones?.[3]), exactZero(zones?.[4]),
        exactZero(cardio?.moderateMinutes), exactZero(cardio?.vigorousMinutes),
      ]);
    }
  }
  // Detect truncation even when the file ends at a complete workout.
  rows.push(metadata('end', total));
  return rows;
}

type Engine = Awaited<ReturnType<typeof csvEngine>>;

export function serializeWorkoutCsvSync(csv: Engine, files: readonly WorkoutFile[]): string {
  return csv.unparse(workoutRows(files)) + '\n';
}

export async function serializeWorkoutCsv(files: readonly WorkoutFile[]): Promise<string> {
  return serializeWorkoutCsvSync(await csvEngine(), files);
}

// Compare a noncanonical decimal with the shortest round-tripping JS
// representation. Ignore insignificant zeros and differences in exponent form.
function significantDigits(text: string) {
  const [mantissa, exponent] = text.split(/[eE]/);
  const [whole, fraction = ''] = mantissa.replace(/^-/, '').split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  const scale = Number(exponent ?? 0) - fraction.length + digits.length;
  return digits.replace(/0+$/, '') + 'e' + scale;
}

function decimal(text: string): number {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) throw new Error('Invalid numeric field "' + text + '".');
  const value = Number(text);
  if (!Number.isFinite(value) || (text !== String(value) && significantDigits(text) !== significantDigits(String(value)))) {
    throw new Error('Number out of range or beyond supported precision: ' + text);
  }
  return value;
}

// Quail returns slices of a decoded batch. On V8 a single UUID can otherwise
// pin an entire month, including columns we already converted to numbers.
// Copy UTF-16 code units exactly, even for long notes and embedded BOMs.
function ownText(text: string): string {
  let result = '';
  for (let start = 0; start < text.length; start += 4096) {
    const codes = new Array<number>(Math.min(4096, text.length - start));
    for (let i = 0; i < codes.length; i++) codes[i] = text.charCodeAt(start + i);
    result += String.fromCharCode(...codes);
  }
  return result;
}

function readSet(row: string[], shared: (text: string) => string) {
  const warmup = row[12], mode = shared(row[14]), value = row[15], unit = shared(row[16]);
  if (warmup !== '0' && warmup !== '1') throw new Error('Invalid warmup flag.');
  if ((!mode || mode === 'bodyweight') && (value || unit)) throw new Error('Unexpected load fields.');
  // Build only the final objects. The model validates the completed workout,
  // including units and cross-field constraints, before anything is returned.
  const set: Partial<Record<keyof WorkoutSet, unknown>> = {
    id: ownText(row[8]), exerciseId: shared(row[9]), exerciseName: shared(row[10]), warmup: warmup === '1',
  };
  if (row[11]) set.loggedAt = ownText(row[11]);
  if (row[13]) set.reps = decimal(row[13]);
  if (mode) set.load = mode === 'bodyweight' ? { mode } : { mode, value: decimal(value), unit };
  if (row[17]) set.durationSeconds = decimal(row[17]);
  if (row[18] || row[19]) set.distance = { value: decimal(row[18]), unit: shared(row[19]) };
  if (row[20] || row[21]) set.elevationGain = { value: decimal(row[20]), unit: shared(row[21]) };
  const zones = row[22] || row[23] || row[24] || row[25] || row[26];
  if (zones || row[27] || row[28]) {
    set.cardio = {
      ...(zones && { zoneSeconds: row.slice(22, 27).map(s => s === '' ? null : decimal(s)) }),
      ...(row[27] && { moderateMinutes: decimal(row[27]) }),
      ...(row[28] && { vigorousMinutes: decimal(row[28]) }),
    };
  }
  return set;
}

function blanks(row: string[], start: number, end = row.length) {
  for (let i = start; i < end; i++) if (row[i]) throw new Error('Unexpected value for ' + header[i] + '.');
}

export function workoutsFromRows(rows: string[][]): WorkoutFile[] {
  if (rows.length < 2 || rows[0].length !== header.length || header.some((name, i) => rows[0][i] !== name)) {
    throw new Error('Missing or unsupported workout CSV schema or columns.');
  }
  const files: WorkoutFile[] = [];
  const unique = uniqueness();
  // Pool only repeated columns, scoped to this parse. Historical names can
  // differ even when the exercise ID matches.
  const strings = new Map<string, string>();
  function shared(text: string) {
    const found = strings.get(text);
    if (found !== undefined) return found;
    const copy = ownText(text);
    strings.set(copy, copy);
    return copy;
  }
  let i = 1;
  try {
    const check = (kind: string) => {
      const row = rows[i];
      if (row?.length !== header.length || row[0] !== kind) throw new Error('Expected a complete ' + kind + ' row.');
      return row;
    };
    while (i < rows.length - 1) {
      const row = check('workout');
      blanks(row, 8);
      const [, id, path, schema, date, createdAt, notes, count] = row;
      const size = decimal(count);
      if (!Number.isSafeInteger(size) || size < 0 || size > rows.length - i - 2) throw new Error('Invalid set count.');
      const sets = new Array<ReturnType<typeof readSet>>(size);
      for (let n = 0; n < size; ++n) {
        ++i;
        const entry = check('set');
        if (entry[1] !== id) throw new Error('Set belongs to a different workout.');
        blanks(entry, 2, 8);
        sets[n] = readSet(entry, shared);
      }
      const workout = validateWorkout({ schemaVersion: decimal(schema), id: ownText(id), date: ownText(date),
        createdAt: ownText(createdAt), notes: ownText(notes), sets });
      const file = { path: ownText(path), workout };
      unique(file);
      files.push(file);
      ++i;
    }
    const end = check('end');
    blanks(end, 1, 7);
    blanks(end, 8);
    if (decimal(end[7]) !== rows.length - 2 - files.length) throw new Error('Unexpected total set count.');
  } catch (error) {
    throw new Error('Workout CSV record ' + (i + 1) + ': ' + errorMessage(error));
  }
  return files;
}

export function parseWorkoutCsvSync(csv: Engine, text: string | Uint8Array): WorkoutFile[] {
  if (typeof text === 'string') checkText(text);
  return workoutsFromRows(csv.parse(text, { dynamicTyping: false }));
}

export async function parseWorkoutCsv(text: string | Uint8Array): Promise<WorkoutFile[]> {
  return parseWorkoutCsvSync(await csvEngine(), text);
}
