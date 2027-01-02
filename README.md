# Rep Journal

Log workouts, follow Markdown workout plans, and review exercise history in the standalone app or in Obsidian.

## File history

Open **Menu → File history**. Choose a month and revision, check the session and set counts, and export a copy or confirm restore. Restoring creates a new revision, so you can return to the version you just replaced. Finish any edits first. If a month disappeared during sync, check that sync has finished before choosing **Restore missing CSV**. A stale preview is rejected.

Capture is free and on by default. Clear **Keep the last 30 revisions per month** to pause automatic capture. The shared vault setting is `fileHistory: false` in `.rep-journal.json`. Existing archives stay available. An explicit restore still protects the working copy. Only canonical monthly CSVs are covered. Automatic exports, plans, notes, caches, legacy files and migration markers keep their existing behavior.

For each journal, `Workouts/2027-01.csv` has a local `Workouts/.history/2027-01.csv.zip`. Existing months are observed in the background. The month selector shows whether an archive exists. Baselines begin after a stable read or before the first protected edit. A missed event, a long-running partial write, or an edit before that baseline can leave gaps. This is a local record of bytes seen by this host. Exclude the history directory from sync and keep a separate off-device backup. Anyone with the ZIP can read the workouts.

If a save reports that history needs attention, check the CSV before repeating the edit. Stop other writers and copy the CSV, ZIP and all sidecars to a safe place. The archive selector shows the live file, backup, staged and previous images when available. Export from a valid candidate before choosing **Recover archive**. That action chooses the history image only. Restoring a CSV is a separate confirmation. Damaged workout rows may still be exported as raw bytes.

When upgrading from the earlier layout, the first use of a month copies a verified archive from .history/Workouts/YYYY-MM.zip if the new location is empty. Originals stay in place. Stop writers and review staged or interrupted copies first. The included @revision-history/zip package is installed from a pinned local tarball.

Without the app, open the ZIP in a normal extractor, consult `manifest.tsv`, and extract a member such as `revisions/000001.csv` to a new name. A copy of `.zip.bak` can be renamed to `.zip`. Keep the originals until you verify the recovered month. See [offline engine and host limits](docs/WASM.md#portable-month-history).

## Standalone app

With Node 22.18 or later, run `npm ci` and use your existing vault folder.

```sh
npm run standalone -- --vault "path/to/vault"
```

Open [Rep Journal](http://127.0.0.1:4317) in a browser on the same computer. Use `--port 4320` for a different port. The legacy `--unit kg` flag selects Metric when the vault has no saved measurement system.

**Today** shows all sets for the local date, grouped by exercise. Choose **Log set**, pick an exercise, and enter your measurements. Come back later and the next set appears on the same day.

After you save, the rest timer shows minutes and seconds since you opened **Log set**, including the time you spent entering measurements. When the form stays open for another set, its first measurement interaction marks that set’s time. You can turn the timer off in Rep Journal settings.

Use the arrows to step between workout days or open **Calendar** to choose a date. You can log or correct a set on an earlier date. If several existing workout files share that date, their sets appear together and their saved notes remain individually editable.

The exercise picker supports names, aliases, and grouped tags. Picking a starter exercise adds its Markdown note to the vault. You can also create a custom exercise from the picker. After saving a set, the form stays open for the next one. **Use last set** fills the compatible fields from the previous day you logged that exercise.

Beat your best weight for the same exercise and rep count to earn a personal record (PR). A toast announces the new record, and a trophy stays beside the set in the log, the set entry form and Progress. The first weight establishes a baseline. Warm-ups, ties and assisted sets don’t count. Added weight has its own records.

Choose **Follow a plan** beside **Log set** on an empty day, or open **Menu → Plans** at any time. Once a plan is active, choose **Start** beside the next exercise in the plan or in the workout log to open its set form. In a superset, saving a set opens the next exercise's form. The regular **Log set** picker suggests the next exercise first, followed by the other exercises in the plan.

Save a plan under your journal folder as `Plans/YYYY/YYYY-MM-DD.md` or `Plans/YYYY/YYYY-MM-DD - Title.md` to show it automatically on that date in the workout log, including dates you open from Calendar. Plans elsewhere are available through **Follow a plan** or **Menu → Plans**.

Use **Menu → Plans → Create split** to put workout plans and rest days in a repeating order. Activate the split to see what's next on Today. The next workout waits until you finish or skip it. [Training splits and workout plan format](docs/WORKOUT-PLANS.md#repeat-plans-with-a-training-split)

Use **Edit set** to correct or delete a set, and **Workout notes** to write or update a note on that day. **Exercises** manages display names, aliases, measurements, grouped tags, and archived exercises. Edit [workout plans](docs/WORKOUT-PLANS.md) in your Markdown editor.

## Weekly summary

Open **Weekly summary** from the Today log to see workout days, sessions and sets for a Monday-to-Sunday week. The donut shows actual recorded time in each heart-rate zone. Its percentages are shares of recorded zone time. The separate intensity total adds moderate minutes and twice vigorous minutes for activities reporting both. Coverage under each total shows how many cardio sessions supplied those measurements.

To add a reading manually, expand **Heart rate & intensity (optional)** when logging a timed or distance-based exercise. Enter zone durations in seconds and intensity measurements in minutes. Leave an unknown field blank. Garmin activity imports can supply the same fields.

## Progress and export

Open Progress from a workout to expand that session's history and select its strength chart point when available. **Menu → Progress** starts at the latest session. The chart opens on **1Y**, or **Max** if the selected point is older. Use the range controls, select a point, or use **Previous** and **Next** to see the date, value and recorded set. The chart plots the mean of the Epley and Brzycki estimates for eligible sets of 2–10 reps and shades the range between them. Logged singles show the weight lifted. Exercise history keeps logged units and opens the group of 50 sessions containing your selection. Choose **Show older sessions** or **Show newer sessions** to extend it. Trophy badges identify the rep count that earned a record, such as **8-rep PR**. Search by exercise name or alias and filter by grouped tags. **Edit exercise** opens the exercise settings.

The 1RM chart runs locally. Obsidian embeds the svgplot WebAssembly renderer in the plugin. The standalone app serves the renderer from its local HTTP server. See [WASM source, checksum and offline verification](docs/WASM.md).

In **Menu → Export**, **Export CSV** and **Export JSON** save dated copies in the journal folder's `Exports` subfolder. The fixed `rep-journal.csv` updates when you log or edit training data. Use **Refresh automatic CSV** to update it after external changes. **Prepare workout context** previews a date-filtered snapshot for your preferred LLM. You can add a training goal, equipment, days per week, and opt in to including workout notes before copying.

### Query progress from the terminal

The progress command requires desktop Obsidian 1.12.2 or later with the native CLI installed. Enable Rep Journal in the target vault and turn on **Settings → General → Command line interface**. Use the vault's name in place of `dev-vault`. Obsidian opens if needed. [Obsidian CLI setup](https://obsidian.md/help/cli)

```sh
obsidian vault=dev-vault help rep-journal:progress
obsidian vault=dev-vault rep-journal:progress exercise="Bench Press"
obsidian vault=dev-vault rep-journal:progress exercise="Barbell Bench Press" since=2026-10-01 format=json
```

Pass an exercise name, alias, or ID. The report lists sessions newest first, with logged sets, estimated one-rep maxes where available, and the same rep-specific records as the Progress screen. The optional `since` date includes that day's sessions. Records still use the full history, including sessions before that date.

The default output is text. With `format=json`, each session includes its recorded `sets` with their original units. When available, `estimatedMax.value` uses the report's `unit` and `estimatedMax.setIndex` identifies the set behind it. Both that index and the entries in `personalRecordIndices` count from zero within the session. Scripts should check that the response parses as JSON. On Windows, Obsidian can print a plain-text error and exit with status zero.

### Export a Progress chart as SVG

Use `format=svg` to write one standalone SVG to standard output. Redirect it to a file to view it outside Obsidian. The plugin can render the chart with its Progress view closed.

```sh
obsidian vault=dev-vault rep-journal:progress exercise="Bench Press" format=svg chart=strength range=Max > strength.svg
obsidian vault=dev-vault rep-journal:progress exercise="Bench Press" format=svg chart=weekly-comparison > weekly.svg
```

The chart choices are `strength` (the default), `weekly-sets`, `weekly-reps`, `weekly-weight`, and `weekly-comparison`. The strength chart includes the Epley–Brzycki range. Its optional `range` accepts `1W`, `1M`, `3M`, `6M`, `1Y`, or `Max`. By default it uses the same initial range as Progress. With `since` and no explicit range, it plots all qualifying sessions.

Weekly charts aggregate up to 12 Monday-starting weeks through the latest qualifying session and include intervening empty weeks. For every chart, `since=YYYY-MM-DD` filters sessions before plotting. The comparison requires recorded weight. Exports include axis labels, units, and theme colors. When automating, validate that the output parses as SVG because Obsidian can return an error message on standard output.

## Obsidian plugin

Select **Workout** on a new tab to open Today. The shortcut is on by default. You can hide it under **Settings → Rep Journal → Workout button on new tabs**.

The **Open workout log** command and the dumbbell ribbon button also open Today. Today follows the vault’s theme and offers the same editing, calendar, and [workout plan](docs/WORKOUT-PLANS.md) views as the standalone app. From **Exercises**, open an exercise’s Markdown note in a new tab.

Choose **Open exercise note** while logging to open the selected exercise’s Markdown note in a new tab. In **Settings → Rep Journal**, choose pounds or kilograms for new entries and estimated 1RM.

Choose **Menu → Plans** to review and start a plan. Use **Start** on the plan in the workout log to log the next planned exercise.

Use the [command-line JSON importer](docs/IMPORT.md) to bring in workouts from FitNotes or another tracker. The importer validates the file and reports errors in JSON so an LLM can help correct them.

For Garmin runs and MTB rides, select **Settings → Rep Journal → Garmin agent integration → Enable or repair** on desktop. For regular updates, make a Garmin Connect Personal API key available to your local agent. Start a fresh chat at the vault root and ask “Preview last month's Garmin runs and MTB rides in my journal.” The [freestanding prompt](prompts/rep-journal-garmin/SKILL.md) also accepts a Garmin activities CSV. [Setup and example requests](docs/IMPORT.md#garmin-connect)

## Data and sync

Choose **Measurement system** in **Obsidian Settings → Rep Journal** or **Menu → Settings** in the standalone app. The two hosts share the saved setting. **Imperial** uses pounds, miles, and feet, and **Metric** uses kilograms, kilometers, and meters. The setting controls new entries and history display. In an exercise editor, choose a specific unit for weight, distance, or elevation gain, or select **Use journal default**. For example, Rowing uses meters by default. Existing sets keep the value and unit originally recorded. The set editor shows those original units, and CSV and JSON exports preserve them.

The plugin, standalone app, and importer use the same journal folder. It defaults to `Rep Journal`. To use a different folder, set **Journal folder** in **Settings → Rep Journal** or edit `.rep-journal.json` at the vault root. Use a vault-relative path such as `Training/Rep Journal`. After editing the file directly, reload the Obsidian plugin. After any folder change, restart the standalone server and reload its browser tab.

Exercise definitions are Markdown notes in `Exercises`. Workouts use monthly CSV. **The first journal open automatically upgrades existing workout JSON.** Before upgrading, finish syncing, back up the vault and close other writers. Use one updated device first. Rep Journal checks the conversion and keeps originals in `Workouts-legacy-v1`. See [migration, recovery and backup cleanup](docs/DATA.md#switch-to-monthly-csv) before resuming sync.

If your records are under the former `Set Ledger` folder, set the journal folder to `Set Ledger` or move the records to your configured folder yourself.

With Obsidian Sync, enable **Sync all other types** on each device so workouts travel with your exercise notes. If a connected vault excludes workout files, Rep Journal shows a cloud warning in the journal header and its plugin settings. An open journal picks up new workout files automatically and preserves an entry you’re editing. Use **Refresh workout log** in Obsidian’s command palette to refresh manually and update the automatic CSV. Before migrating, close journal writers and pause Sync everywhere. Update all devices before resuming. Avoid simultaneous edits to a month on different devices because a single CSV contains all its sessions. Enable **Show all file types** in Files and links to see exports in Obsidian’s file explorer. See [Obsidian Sync settings](https://obsidian.md/help/sync/settings) and the [data format](docs/DATA.md).

## Install a local build

Run `npm ci` and `npm run build` with Node 22.18 or later. Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/<config-folder>/plugins/rep-journal/` (`.obsidian` is the usual config folder). Reload Obsidian, enable **Rep Journal** under **Community plugins**, and run **Open workout log** from the command palette.

Rep Journal is an early preview. The [engineering report](docs/PERFORMANCE.md) covers measured latency, storage and migration verification. Native mobile and live Sync testing remain pending.

## Development

Run `npm run dev` to rebuild the plugin on source changes. Use a separate test vault and run `npm run lint`, `npm test`, and `npm run build` before opening a pull request. Rep Journal is licensed under [MIT](LICENSE).

See the [engineering report](docs/PERFORMANCE.md), [reproducible benchmarks](docs/BENCHMARKS.md), [Progress](docs/PROGRESS.md), [Quail CSV integration](docs/CSV.md) and [UI tests and screenshot reviews](docs/UI-TESTING.md#screenshot-gallery).
