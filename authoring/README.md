# Authoring for Rep Journal

Start with [Press.md](examples/Press.md). These are fictional targets. Keep completed workouts separate. Ask about missing units, dates and uncertain text. Never infer completed sets from a plan.

## Offline checks

Extract authoring.zip into an empty directory. Use Node 22.18 or later. No npm install or connection is needed. From that directory run

```sh
node check.mjs plan examples/Press.md
node check.mjs plan examples/Legs.md
node check.mjs split examples/Rotation.md examples/Press.md examples/Legs.md
node check.mjs note examples/Carry.md
node check.mjs import examples/workouts.json preview.csv
node check.mjs plan examples/Broken.md
```

Expect parsed JSON, then one workout and two sets for the import. The last command deliberately fails. Replace Mystery Machine with Bench Press and add a second exercise or remove the superset mode. See manifest.json for expected results. The checker reads an empty journal with starter names. Pass extra exercise note paths after a plan to include custom names. Split checks resolve links by supplied plan filenames. Check each plan separately. Your actual vault may have different names or conflicts.

## Markdown you can write

The journal defaults to `Rep Journal/` inside the vault. Use UTF-8. Save a plan as `Plans/Press.md`, or use `Plans/2027/2027-01-02 - Press.md` for a local calendar date. Open Menu → Plans and choose Start plan.

- An optional opening `# Title` and introduction precede one or more `## Section` headings. Add `### Exercise name` below a section. Include at least one available exercise in the plan. Use an existing unarchived name or alias, with no extra targets in the heading. Add any missing starter via Log set first.
- Targets such as “3 sets of 8 at 60 kg” and rest times go on the following lines. They are instructions. They never log a set. A section may contain only instructions. To rotate exercise entries, put `Mode: superset` as the first nonblank line below a section, with at least two exercises.
- Put [Rotation.md](examples/Rotation.md) directly in `Splits/` alongside the generated rotation state. Put [Legs.md](examples/Legs.md) and Press.md in Plans. Each numbered item links to one plan with `[[Press]]` or specifies `Rest` or `Rest: easy walk`. Repeat an item to repeat a day. Use a full path like `[[Rep Journal/Plans/Press.md]]` for duplicate names. Activate under Menu → Plans. Workout turns wait for completion or skip. Rest advances by local day.
- Use Exercises in the app to create a note or follow [Carry.md](examples/Carry.md) in `Exercises/`. YAML between --- lines uses schema 1. Generate a new lowercase UUID per new exercise with `node -p "crypto.randomUUID()"`. Keep set_ledger_id stable on rename and preserve old names in aliases. Copying a UUID into two notes breaks identity. Keep exercise_name, weight_unit (lb or kg) and load_mode (weight, bodyweight, added or assistance). Use a nonempty exercise_measurements list. Optional weight_unit_override, distance_unit and elevation_unit control new entries and display. Use exercise_tags like region/Upper Body, role/Main, muscles/Chest, movement/Push, activity/Strength or custom/Home. Keep archived false to log. Put prose below the YAML.

## Completed work and imports

Prefer [workouts.json](examples/workouts.json) for completed sessions. Supply a workouts array with local YYYY-MM-DD date, optional notes and ordered sets per session. Reference an exerciseName or exerciseId. Resolve ambiguous matches with the catalog. Declare new exercises in exercises with name, optional aliases and measurements (weight, reps, time, distance, elevationGain). Omit unknown timestamps. If present, createdAt and loggedAt use UTC like 2026-12-31T08:00:00.000Z. Omit IDs to let the importer generate stable IDs for retries.

Use reps (integer 1–1000), load with value and unit (lb or kg, optional mode weight, assistance or added), durationSeconds (positive integer), distance with value and unit (m, km, mi, yd or ft), elevationGain with value and unit (m or ft). Preserve recorded precision and units. For cardio, optional zoneSeconds has five entries with null for unknowns. moderateMinutes and vigorousMinutes are optional. Attach whole-session totals once.

The offline import command previews against an empty journal. Its optional output argument writes a new derived CSV and refuses overwrites. For the actual import, back up the vault and close other writers. Run these from a Rep Journal checkout after npm ci. Review the catalog and preview, fix issues and only then use the final command. The write can upgrade legacy workout storage.

```sh
npm run --silent import -- --vault "path/to/vault" --catalog
npm run --silent import -- --vault "path/to/vault" --input workouts.json
npm run --silent import -- --vault "path/to/vault" --input workouts.json --apply
```

Leave Workouts/YYYY-MM.csv, Workouts/format.rj, Splits/rotation.json and Exports to the app. The monthly files store workout, set and end records with stable logical paths. Exports/rep-journal.csv contains one row per set, current names and spreadsheet protection for formula-like text. It omits fields needed for full restoration. Use a CSV reader. Quoted cells can include commas or newlines, and a literal double quote is doubled. Never round source measurements or edit canonical CSV in a spreadsheet.
