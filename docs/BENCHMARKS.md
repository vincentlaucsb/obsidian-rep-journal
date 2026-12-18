# Rep Journal measurements

See the [heap investigation](HEAP.md) for the revised harness, comparable application memory profiles and 500k results. The original numbers below predate the memory changes.

The [storage and CPU comparison](bench/comparison.md) includes individual medians and p95s. The [raw baseline](bench/before.json) and [new run](bench/after.json) additionally record call counts, bytes, GC events, heap and process RSS. [Progress](PROGRESS.md) covers interaction timing and browser limitations. [Workout CSV](CSV.md) covers the parser experiment.

## Results

The [standalone disk baseline](bench/disk-before.json) and [monthly CSV run](bench/disk-after.json) show where reducing file count matters. Numbers are median / p95 in milliseconds. The application record cache starts cold. The generated fixture has already warmed the operating system cache and initialized Quail. The [parser experiment](bench/parser.json) measured another 3.4 ms for a cold engine.

| Sets | Cold JSON | Cold CSV | Warm JSON | Warm CSV |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 36.9 / 71.8 | 45.2 / 77.4 | 4.1 / 5.7 | 4.0 / 5.3 |
| 10,000 | 117 / 122 | 91 / 101 | 12.8 / 15.6 | 4.0 / 5.4 |
| 50,000 | 511 / 672 | 296 / 411 | 54.9 / 60.7 | 9.5 / 15.3 |
| 100,000 | 993 / 1,274 | 586 / 811 | 109 / 137 | 20.2 / 34.7 |

Workout sizes below count UTF-8 content, including the format marker in the CSV column. Journal totals add the 96 exercise notes and automatic export. The final column adds a byte-for-byte copy of the legacy workout files. Filesystem allocation blocks, sync version history, independent backups and transient write buffers are excluded.

| Sets | Workout JSON | Workout CSV | Reduction | Files before → after | Journal before | Journal after | With legacy backup |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 347,477 | 200,691 | 42.2% | 50 → 31 | 586,774 | 439,988 | 787,465 |
| 10,000 | 3,474,200 | 1,901,275 | 45.3% | 508 → 32 | 5,554,788 | 3,981,863 | 7,456,063 |
| 50,000 | 17,371,112 | 9,502,551 | 45.3% | 2,566 → 128 | 27,635,676 | 19,767,115 | 37,138,227 |
| 100,000 | 34,776,913 | 18,999,257 | 45.4% | 5,128 → 254 | 55,267,240 | 39,489,584 | 74,266,497 |

In the in-memory adapter, 100k-set cold ingestion increased from 394 to 417 ms. Validation and converting CSV strings to typed objects cost CPU. The desktop cache reduced reload metadata calls from 5,248 to 351, with a 2,555-byte format marker read. The interactive UI bypasses these reloads. Building the index took 24.6 ms. The first report took 15.0 ms and cached switches took 0.007 ms of data work. With [one dominant exercise](bench/dominant-after.json), the first report alone took 64.2 ms and cached switches took 0.015 ms ([baseline](bench/dominant-before.json)).

At 100k sets the January day insert and subsequent edit each rewrote 79,778 bytes, up from 465 bytes. Removing the set rewrote 79,615 instead of 169. The insert took 3.5 ms versus 0.22 ms for the small JSON file. Editing and deleting still need global PR checks, taking 57 and 50 ms before background work. A derived export adds about 20.5 MB per completed change. Reusing escaped repeated strings, encoding a workout prefix once and yielding between chunks reduced the median outstanding work after insert from 238 to 167 ms. The output file remains a full snapshot.

Memory is a trade-off. The adapter suite ending at 100k sets retained 257 MB of JS heap versus 143 MB previously. Peak process RSS rose from 820,424 to 1,504,768 KiB across the suite. These values include fixture creation, repeated fresh repositories, typed records, validation indexes, CSV row arrays and complete export generation. Observed GC activity during the 100k stage fell from 186 events / 786 ms to 137 / 633 ms. Device-specific allocation pressure and long-term retention need native profiling.

The original [pre-change measurement](bench/initial.json) and [intermediate build](bench/intermediate.json) are retained for transparency. The intermediate run overlapped UI testing and still rechecked every set ID on unchanged scans. Its 100k reload took 60 ms. After introducing incremental partition validation and interruptible exports, both adapter revisions were run sequentially again with the same harness. The comparison uses that final pair. Desktop background activity causes substantial variation, especially for ingestion and GC.

## Reproduction

Use Node 22.18+ and `npm ci` in a checkout. The recorded runs used Windows, Node 25.9.0 and a Core i5-12400. Keep power settings and background load comparable. Neither the in-memory nor the disk harness takes a vault path. The disk run creates a temporary synthetic vault.

Use `npm run bench:storage`, `npm run bench:analytics`, `npm run bench:parser` and `npm run bench:ui` individually or `npm run bench` for all four. Run `npm run bench:memory -- 100000,500000` separately to sample live objects without interfering with timers. Browser runs need a Playwright Chromium installation. For machine-readable results run the Node commands directly.

```sh
node --expose-gc scripts/bench/run.ts all > after.json
node --expose-gc scripts/bench/run.ts disk > disk-after.json
node --expose-gc scripts/bench/run.ts analytics 100000 7 dominant > dominant-after.json
node --expose-gc scripts/bench/run.ts storage 1000,10000 7
node --expose-gc scripts/bench/run.ts analytics 500000 5
```

Arguments are suite, comma-separated set counts, repetitions and optional `dominant`. Default sizes are 1k, 10k, 50k and 100k with seven repetitions. Use fewer sizes to isolate process memory. The 500k stress run needs additional memory. The `all` runner covers the adapter and in-process analytics. Run `disk` separately to include Node filesystem calls and YAML parsing.

To reproduce the baseline, check out `f1b0a5f` separately, install its dependencies, copy this revision's `scripts/bench/` into its `scripts/`, then run the same commands there. The runner detects available storage and analytics modules in each revision. From the new checkout run the following, replacing the paths with your trusted comparison checkout and results.

```sh
node scripts/bench/compare.ts ../base/before.json after.json > comparison.md
node scripts/bench/oracle.ts ../base
```

The pull-request workflow uses the proposed harness against the base and merge checkouts on one read-only runner. It uploads JSON and a Markdown summary. A change of 15% or more is highlighted for investigation. Timing never gates CI. Assertions on valid data, final export bytes and differential correctness do gate the job. The workflow does not use repository secrets or persist checkout credentials.

## What is measured

- Seed 240229 generates 96 exercise notes, hot and rare exercises, archived notes, historical names, mixed loads and units, timed and untimed entries, cardio, multiline Unicode text, same-date sessions and empty workouts. Workouts start in 2004 and span several years. Synthetic UUIDs have constant lengths. Sequential IDs make the data reproducible and are unsuitable for measuring compression. The dominant distribution assigns roughly 90% of sets to one exercise.
- `ingest` loads a fresh Obsidian adapter and repository over an already populated MemoryVault. Module loading, fixture generation, startup export and the browser are excluded. `reload` reuses the repository and ledger record cache. The mock returns files hidden from Obsidian’s Markdown index and lists only immediate children. Its YAML subset uses JSON frontmatter. I/O counts are logical, with file bodies distinguished from stat, list and existence calls. In-memory index lookups are excluded. `readBytes` and `writtenBytes` count UTF-8 payloads. Export writes appear separately. Counts are from the median-time sample and can vary between first and subsequent requests.
- `readProgress` exercises the compatibility adapter method. The new UI uses its loaded ledger directly. `externalEdit` changes an exercise in the mock vault, signals the adapter, reloads and verifies its new name. `disk` uses `readImportVault`, the standalone and importer path, on actual files just written. This excludes HTTP transfer, layout and painting.
- `insert` logs a historical day set, `edit` changes that set, and `delete` removes it. The corresponding `after…` value accounts for remaining automatic export and deferred record checking. The harness waits before the next mutation and compares the last automatic export byte-for-byte against a fresh repository. `refreshExport` measures explicit refresh including full source validation. The first pass creates the export. Later refreshes normally find existing identical bytes. `exportCpu` isolates `toCsv`.
- `buildIndex`, `firstReport` and `firstSwitch` are separate single observations. `analytics` alternates two warmed reports without DOM or I/O. `oracle.ts` compares every report for 96 IDs on two 10k-set datasets, both unit systems, all six ranges, CLI text and JSON, SVG renderer inputs and derived CSV bytes against the previous implementation. The SVG comparison stops at renderer inputs. Actual rendering is exercised separately by the UI suite.
- Median and p95 use nearest rank. With seven samples p95 is the maximum. One-time measurements are explicitly labeled. Peak RSS is a process high-water mark across sizes. Heap figures include the fixture and any retained objects at forced GC boundaries. GC times sum observed performance events and cannot directly quantify frame loss. Do not extrapolate desktop results to native mobile or treat a mock vault as a disk benchmark.
