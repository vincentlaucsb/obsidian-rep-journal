# Rep Journal data format

The vault contains the source data. `Exercises`, `Workouts`, `Splits`, and `Exports` live under the journal folder, which defaults to `Rep Journal`. Set **Journal folder** in the Obsidian plugin settings or create `.rep-journal.json` at the vault root with a JSON object such as `{"journalFolder":"Training/Rep Journal"}`. The Obsidian plugin, standalone app, and importer all use this setting. Use the same setting on each device.

The optional `measurementSystem` setting in the same file accepts `imperial` (lb, mi, ft) or `metric` (kg, km, m). Imperial is the default. An existing Obsidian preference for kilograms or a standalone launch with `--unit kg` selects Metric until you save a shared system. Changes affect new set entry, history display, and estimated 1RM.

## Exercise notes

| Property | Value |
| --- | --- |
| `set_ledger_id` | Stable UUID. Sets keep this reference when the exercise name or filename changes. |
| `set_ledger_schema` | `1` |
| `exercise_name` | Display name |
| `aliases` | Search names for the same exercise. Changing the display name in the plugin saves the previous name as an alias. |
| `exercise_measurements` | Nonempty list containing any of `weight`, `reps`, `time`, `distance`, and `elevationGain`. |
| `distance_unit` | Optional distance entry and display override, one of `m`, `km`, `mi`, `yd`, or `ft`. |
| `elevation_unit` | Optional elevation gain entry and display override, either `m` or `ft`. |
| `exercise_tags` | List of grouped labels such as `region/Upper Body`, `role/Main`, `muscles/Shoulders`, `activity/Strength`, `movement/Push`, and `custom/Home`. |
| `equipment` | Legacy text from older notes. Equipment distinctions in new notes can go in the display name, as in `Dumbbell Curl`. |
| `load_mode` | Legacy load setting. Existing `added` and `assistance` exercises keep their load semantics. Notes without `exercise_measurements` default to reps for `bodyweight` or weight and reps for other modes. |
| `weight_unit` | Legacy exercise metadata, retained for compatibility. |
| `weight_unit_override` | Optional weight entry, display, and 1RM override, either `lb` or `kg`. |
| `archived` | Boolean. Archived exercises remain available in Progress. |

The note body can hold user notes and links. Keep the ID when changing the name or moving the file within the `Exercises` folder. Starter exercise notes are created when you choose them with **Log set**. Tags filter the pickers and work independently of set measurements and estimated 1RM.

New exercise files use readable names such as `Bench Press.md`. If a name is taken, Rep Journal adds a number. The **Tidy exercise notes** command renames the older UUID-based files through Obsidian and adds an **Exercise guides** section when a known guide or note source is available. It keeps the exercise IDs and existing note text.

An older note without `exercise_tags` shows the starter tags if its name or alias matches a single starter exercise. Saving it writes your chosen tags. An explicitly empty list stays empty.

## Switch to monthly CSV

**Workouts upgrade automatically.** Opening the journal in Obsidian, requesting a Progress report through the plugin, or starting the standalone server initializes monthly CSV. A valid import or Garmin backfill with `--apply` also upgrades storage before writing. New journals start with an empty format marker. Updated clients never save workouts to JSON. Markdown, journal settings and export formats are unchanged.

1. Before opening the updated journal, finish synchronization and make an independent backup. Pause sync and close other writers on all devices. Check space for the original files, converted tables and temporary copies. Upgrade all clients before editing again.
2. Start one updated client with the complete vault. Let it finish verification. Large histories can take longer on first open because the client checks every record before archiving the originals. If the upgrade stops, resolve the reported issue and reopen the journal. Keep all copies until verification succeeds.
3. Optionally run the following commands from this checkout with Node 22.18 or later after `npm ci`. The first and last commands validate without writing. The middle command runs the same conversion manually, useful for a preflight upgrade or recovery with the apps closed.

```sh
npm run migrate -- --vault "path/to/vault"
npm run migrate -- --vault "path/to/vault" --apply
npm run migrate -- --vault "path/to/vault"
```

4. If you ran the commands, confirm the last report says `current`. Compare important historical sessions, and refresh the automatic export. Check each device's **Sync all other types** setting before resuming sync. Allow all files to arrive before editing on another device.
5. **Reclaim space** only after verification. With writers stopped, copy `Workouts-legacy-v1` to a separate backup outside the synced vault. Compare the copy with the archive, confirm the preview still says `current`, and remove only the verified `Workouts-legacy-v1` directory from the journal. Rep Journal never purges this archive automatically. Keep an independent backup even after removing the synced copies.

### Authority, interruption and recovery

- Before `Workouts/format.rj` is published, original JSON is authoritative. The upgrader discovers flat and four-digit year directories and validates every source. Duplicate keys, unsupported fields, invalid text, lossy numbers, duplicate IDs and conflicting session keys stop migration. A reserved dated key with a different workout date must be renamed to a unique non-date filename before conversion.
- Node writers use the import lock. Obsidian shares an in-flight upgrade across views in one vault. The upgrader stages monthly files without overwriting existing destinations. It rereads the monthly files using the production decoder and compares every logical key, workout field and ordered set, including all optional units and measurements. A matching file from a previous run is reusable. A mismatch stops the operation. The upgrader rechecks the source list and bytes, then writes and verifies the marker. Each original is copied to its matching relative path under `Workouts-legacy-v1`, checked byte for byte, and removed from the active directory only after the backup and source agree. The upgrader moves each active original to a unique `.pending` file in the archive, verifies it again against the backup, then removes that temporary file. A crash may leave such a file. Keep it until you have reconciled its contents with the corresponding backup and live records. The upgrader checks committed outputs again after archival.
- After the marker appears, CSV is authoritative. A retry checks any remaining JSON against the current CSV before archiving it. A completed retry validates the current tables and leaves later CSV edits intact. Neither host merges mixed representations. Incomplete, malformed or conflicting data produces issues and prevents publishing a partial automatic export. Reopen the journal to resume after an interruption, or close the apps and run the preview and apply commands. An existing archive without a marker blocks initialization to protect against partial sync. An abandoned `.rep-journal-import.lock` at the vault root can be removed after confirming that no import, migration or journal write is running.
- A corrupt or unexpected staged file requires manual reconciliation. Preserve a copy of both versions outside the active directory. Before commit, restore a complete JSON tree and move only the failed staged outputs aside before retrying. After commit, restore missing or corrupt tables from a trusted copy and reconcile conflicting records by workout and set IDs. A mismatched JSON copy from an older client may contain unique edits. Preserve it and incorporate those edits before retiring it. Never resolve conflicts by comparing row counts or file dates alone.
- **Rollback** with writers and sync stopped. Save the entire current journal outside the vault. If CSV has changed since migration, first reconcile those changes into the recovery copy of the JSON records. In a separate copy of the vault, move the CSV tables and marker out of `Workouts`, restore the original relative JSON paths from the archive and any still-active originals, and verify the log and export with a pre-upgrade client. Move the archive outside the restored journal and use the older client on all devices if you intend to stay on JSON. An updated client will upgrade it again. Restore that verified journal on each device before resuming sync. Simply removing the marker or reinstalling an old plugin does not roll back the data.

No transaction spans the files or devices. The import lock does not stop Obsidian, day logging, sync software or text editors. The initial month list detects out-of-order arrival or disappearance of a migrated partition. A month created later can arrive independently. A complete deletion of that later file or a valid last-writer-wins replacement is indistinguishable from an intentional external edit. Keep file history and never edit the same month simultaneously on different devices. Refresh manually if a sync replacement preserved its timestamp and the host emitted no event.

### CSV storage layout

```text
Rep Journal/
  Exercises/Bench Press.md
  Plans/2026/2026-12-17.md
  Workouts/format.rj
  Workouts/2026-11.csv
  Workouts/2026-12.csv
  Workouts-legacy-v1/2026/2026-12-17-day.json
  Splits/Upper Lower.md
  Splits/rotation.json
  Exports/rep-journal.csv
```

The marker is small structured state, for example `{"version":1,"months":["2026-11","2026-12"]}`. Its extension keeps older JSON scanners from treating it as a workout. Preserve it along with the tables. The [CSV schema](CSV.md) defines all columns, quoting, version checks and WASM integration. The date selects the physical month. A workout row retains a logical filename relative to `Workouts` so a session stays identifiable across conversion, even when several sessions share a day. The app and import results still expose those stable keys as `path`. In a CSV journal the corresponding disk file is `Workouts/YYYY-MM.csv`.

Each month orders sessions chronologically by local day and the existing start-time and ID tie breakers. Sets follow their workout in recorded order. The Today preview reads only the relevant month of workout bodies, followed by full history loading. A fresh complete report or export reads every month. A change replaces one complete table, including counts and a final integrity row. Blind append would not support backdated entries, ordered edits, deletion or those count checks. Desktop writers use a shared per-file lock, revision checks and staged replacement. The mobile adapter uses create or process against current bytes. Keep backups because these APIs cannot guarantee crash durability or exclude external writers.

Exercise definitions, plans and splits stay in Markdown. The small rotation object and root settings stay in JSON because each represents one structured state with optional fields. The automatic set export retains its original separate format and spreadsheet escaping.

## Workout fields and legacy JSON

Each workout file has `schemaVersion`, `id`, local `date` (`YYYY-MM-DD`), UTC `createdAt`, `notes`, and an ordered `sets` array. Several files can share a date. Each set stores `id`, `exerciseId`, `exerciseName` at entry, and the measurements recorded for that set.

Older clients wrote one JSON file per session directly in `Workouts` or in a year subfolder. Both layouts are migration inputs. Daily entries still use the logical key `YYYY/YYYY-MM-DD-day.json`. Today and the calendar include all sessions on the selected date. Editing a session updates its monthly table.

| Set field | Value |
| --- | --- |
| `loggedAt` | Optional UTC timestamp for a set logged today. The journal records when the lifter opened the entry form, or first interacted with the next set’s measurements if the form stayed open. Older clients recorded the save time. Edits preserve it. Backdated entries and older sets can omit it. |
| `reps` | Whole-number repetitions. |
| `load` | Weight with `mode`, `value`, and original `unit` (`lb` or `kg`). Reps-only records can use `{ "mode": "bodyweight" }`. Assisted and added loads store the positive amount assisted or added. |
| `durationSeconds` | Positive whole seconds. |
| `distance` | Positive `value` with its original `unit`. |
| `cardio` | Optional object with `zoneSeconds` (five entries, in zone order), `moderateMinutes` and/or `vigorousMinutes`. Each reported value is finite and nonnegative. A missing zone is `null`; zero is recorded time. |
| `elevationGain` | Optional nonnegative `value` with its original `unit` (`m` or `ft`). Blank means absent. Zero records a measured gain of zero. |

The `warmup` flag remains in saved files and exports for compatibility. New sets store `false`, and edits preserve the original value.

The day view groups sets by exercise and uses recorded set times to order entries from different files. Untimed entries retain their recorded sequence within a file. A gap between sets does not start another workout.

New daily entries use a UUIDv8 set ID whose first eight characters encode the local workout date as `YYYYMMDD`. Retrying the same entry checks the logical day record for its ID. Imports and existing sets retain their original IDs.

Workout files that use only the original reps and load shape retain schema version `1`. Adding time, distance, elevation gain, cardio measurements, or a set without both reps and load advances that file to schema version `2`. Version `2` can contain both old and new set shapes. Editing a recorded measurement uses its original unit and precision. Enable **Elevation gain** on an exercise to add it when logging a set or editing a set with no elevation recorded. Clear the field in the set editor to remove the measurement.

The log, previous workout day, and Progress use exercise unit overrides when present and journal defaults otherwise. Converted weight and displayed distance use up to two decimal places. Elevation gain displays whole units. Choose **Use journal default** in the exercise editor to clear an override. Imports preserve set units and create exercise overrides only when specified by the declaration or starter exercise.

## Training splits

Split definitions are numbered Markdown notes in `Splits`. `Splits/rotation.json` is written by the journal and stores the active definition, its current ordinal, availability date, latest completion, and the ID of an in-progress attempt. Each date is a local calendar date. Sync the Markdown files and the rotation file when using multiple devices. Section and exercise position during an attempt are saved on the device. Workout records and exports contain the sets you log. [Training split format and controls](WORKOUT-PLANS.md#repeat-plans-with-a-training-split)

## Analytics and exports

- Rep Journal updates `Exports/rep-journal.csv` in the active journal folder in the background. It refreshes when you open or refresh the journal, add, edit, or delete a set, or save an exercise definition. Manual exports create dated copies. If source records cannot be read, the last complete export stays in place. The journal reports any export error. To retry, run **Refresh workout log** from Obsidian’s command palette or select **Refresh automatic CSV** in the standalone app’s Export view.
- Progress, the progress CLI, and workout context select the highest unrounded value per session from sets of 1–10 reps with a positive ordinary external weight. Singles use the weight lifted. For 2–10 reps, convert the weight to the exercise override or journal default and take the mean of Epley (`weight × (1 + reps / 30)`) and Brzycki (`weight × 36 / (37 − reps)`). Progress shades the range between these two estimates. An actual max can fall outside this range.
- CSV uses one row per set, ordered by session and set order. Optional measurements have empty cells when absent. After `duration_seconds`, `distance_value`, and `distance_unit`, CSV includes `elevation_gain_value` and `elevation_gain_unit`. All measurements use their recorded values and units. Exercise names resolve to the current exercise when available, with the set's recorded name as a fallback. Values that could be interpreted as spreadsheet formulas are escaped. Use JSON for exact text and optional heart-rate and intensity measurements.
- JSON contains the exercise properties and workout records with IDs, units, and workout notes. The export schema is `2` and includes the original version for each workout record. The Markdown body of an exercise note lives in the vault. Keep the vault files for a complete backup of those notes.
- Workout context includes selected dates, all logged sets on those dates, and exercise summaries. Workout notes are opt-in. Copying contextualizes the selected data for an LLM you use separately.

Unreadable records, unsupported schemas, and duplicate record IDs are listed in the workout tab. Resolve the listed files and refresh before exporting a complete dataset.
