# Progress and CSV engineering report

**Automatic upgrade** · New journals use monthly CSV. Existing journals run [verified migration](DATA.md#switch-to-monthly-csv) once on first use. The timings below start with already converted files. First use additionally reads and validates the legacy history, writes and verifies monthly partitions, and archives each original. Peak memory during conversion includes both parsed histories and source text. The heap figures describe normal use after conversion. The updated production plugin is 2,107,665 bytes, 14.7% above the JSON baseline.

**Follow-up** · [Heap profiles and the 500,000-set stress test](HEAP.md) supersede the memory conclusions and stress-test limitation of the original study below. With 100,000 sets, one loaded CSV journal now adds 32.9 MB above the mock vault. The original CSV code added 71.6 MB. The original mixed-suite figures included extra benchmark-only ledgers.

**At 100,000 sets, warm Progress opened in 12 ms median and 16 ms p95.** The standalone browser issued no Progress data requests across 20 repetitions. Monthly storage used 45.4% fewer workout bytes. The main costs are higher memory use, a larger plugin, slower CPU-only conversion and rewriting one month per change.

The baseline is `f1b0a5f`. The same seeded histories ran on a Core i5-12400, Windows, Node 25.9 and headless Chromium 158. Browser times run from event dispatch through the finished DOM and forced layout, excluding input scheduling and final paint. They include chart work with a supplied ledger. Disk timings use temporary vaults with warm OS caches. See [methodology and raw measurements](BENCHMARKS.md), [browser details](PROGRESS.md), [parser measurements](CSV.md) and [every adapter operation by size](bench/comparison.md). Timing varies with machine load. The initial and intermediate runs are also retained.

## Performance comparison

Times are milliseconds, median / p95. The change column compares medians. Browser measurements use 20 samples and storage measurements use seven. The first chart separately took 1,126 → 96 ms in a single observation including renderer startup. The first picker took 31 → 36 ms including the new lazy index.

| Metric, 100k sets | Before | After | Change |
| --- | ---: | ---: | --- |
| Warm Progress | 1076 / 1385 | 12 / 16 | 98.9% faster |
| Exercise switch | 1061 / 1359 | 11 / 18 | 99.0% faster |
| Max range | 39 / 66 | 39 / 45 | Same median |
| 1Y range | 19 / 26 | 8 / 10 | 58% faster |
| Point | 1 / 2 | 1 / 1 | Same median |
| Previous | 2 / 2 | 1 / 1 | 1 ms faster |
| Next | 1 / 2 | 1 / 1 | Same median |
| Expand history | 10 / 12 | 1 / 2 | 90% faster |
| Standalone cold ingestion | 993 / 1274 | 586 / 811 | 41% faster |
| Standalone warm ingestion | 109 / 137 | 20 / 35 | 81% faster |
| Mock vault cold ingestion | 394 / 425 | 417 / 450 | 6% slower |
| Insert day set | 0.22 / 0.29 | 3.50 / 6.59 | 3.28 ms slower |
| Edit historical set | 59.7 / 79.0 | 56.9 / 66.0 | 5% faster |
| Delete set | 70.8 / 80.1 | 50.1 / 63.1 | 29% faster |
| Manual automatic-export refresh | 503 / 545 | 478 / 562 | 5% faster |
| Outstanding work after insertion | 238 / 263 | 167 / 200 | 30% faster |
| Plugin main.js, bytes | 1,837,285 | 2,106,330 | 14.6% larger |

The original browser spent most of the opening time building every session and set row. The old host query also did 5,248 metadata operations even on a warm desktop cache hit. The new screen queries its own index, resolves only the selected exercise, and initially mounts 50 session summaries and one list of sets. Selecting a point uses the existing SVG. The Svelte plan view stays outside this path. The first chart still pays to initialize svgplot. An ordinary page load with an intercepted ledger took 826 → 834 ms once, including asset delivery. This is separate from filesystem timing.

The standard desktop run met the interactive targets. With one exercise accounting for roughly 90% of sets at 390 CSS pixels, Max reached **98 ms p95**. The chart must lay out thousands of individually selectable markers. The much smaller 1Y view reached 18 ms p95. A provisional target on this desktop is under one second for standalone cold ingestion of 100k sets, with warm Progress under 100 ms and first chart selection under 150 ms. At 390 pixels the typical run met the same warm targets. Device budgets need physical mobile measurements.

## Storage comparison

All sizes are bytes. Totals include generated exercise notes and the automatic export. The backup column adds all legacy files to the new total. File counts include the format marker and exclude notes and exports.

| Sets | JSON | Monthly CSV | Reduction | Files before → after | Total before → after | Total with backup |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 347,477 | 200,691 | 42.2% | 50 → 31 | 586,774 → 439,988 | 787,465 |
| 10,000 | 3,474,200 | 1,901,275 | 45.3% | 508 → 32 | 5,554,788 → 3,981,863 | 7,456,063 |
| 50,000 | 17,371,112 | 9,502,551 | 45.3% | 2,566 → 128 | 27,635,676 → 19,767,115 | 37,138,227 |
| 100,000 | 34,776,913 | 18,999,257 | 45.4% | 5,128 → 254 | 55,267,240 → 39,489,584 | 74,266,497 |

The 100k insert rewrote 79,778 bytes versus 465 bytes. A single table per month avoids coordinating two publications across Sync. A yearly table would rewrite up to 921,385 bytes in this dataset. Monthly physical order aids inspection and date routing. A day preview skips other months. Reading one month still transfers its entire body. The automatic export is a separate full snapshot of roughly 20.5 MB. After a save the plugin can coalesce pending requests and stop superseded encoding between chunks. It retains the original CSV escaping, formula guards and column order. The standalone server also queues exports and checks source revisions. Explicit edits on the standalone server still await the export queue. Neither host publishes an export from an incomplete read.

In the adapter suite ending at 100k sets, retained JS heap increased from 143 to 257 MB and process peak RSS from 820,424 to 1,504,768 KiB. This includes generated fixtures, repeated repositories, charts' data, intermediate arrays and complete exports. This is a meaningful cost, especially for constrained devices. No persistent cache, parallel parsing or extra database is required. Future work should profile live native heaps, string retention across the WASM bridge and batch delivery before adding more indexes.

## Parser comparison

Median ms across the full 100k history, in memory. JSON uses one file per session. Both CSV engines use monthly partitions. Quail initialization after importing its module took 3.385 ms separately. Input decoding, row allocation and validation are included where the operation requires them.

| Workload | JSON.parse or stringify | Quail 0.1.1 | Papa Parse 5.7.2 |
| --- | ---: | ---: | ---: |
| Parse string | 83.2 | 120.4 | 162.8 |
| Parse bytes | — | 113.8 | — |
| Parse as records | — | 277.3 | — |
| Validated domain ingestion | 243.1 | 440.4 | 493.2 |
| Serialize | 61.1 | 620.6 | 957.3 |

Lower file count explains why the standalone disk results improved despite slower in-memory conversion. The production build embeds both offline engines, shares one initialization promise and uses single-threaded array parsing. Two workers on one monthly Blob cost 161 ms cold versus under 1 ms serial. [Quail feedback](CSV.md#feedback-for-quail) covers synchronous bindings, offline packaging, memory growth, diagnostics and row allocation. Independent Papa fixtures and repeated growth tests found no reproducible parser corruption.

## Algorithmic complexity and cache lifetime

N is total sets, W workouts, H sessions and S sets for one exercise, K visible points, P monthly files and M records in a touched month. The table assumes ordinary session sizes. See [the full cost model](PROGRESS.md#cost-model) for exceptions.

| Operation | Previous | New |
| --- | --- | --- |
| Ingest, including ordering | O(N + W log W), O(W) files | O(N + W log W), O(P) files |
| Cross-file ID validation | Per-workout set check | O(N) initial, O(P + changed records) warm |
| Report data | O(N + W log W) per selection | O(S + H log H) first, O(1) cached |
| Range extraction | O(H) | O(log H + K) |
| Marker lookup | O(K) | O(1) |
| Next and Previous | O(1) | O(1) |
| History DOM | All sessions and sets | 50 summaries and one session, expandable |
| Canonical rewrite | One workout | O(M) plus local ordering |
| Full derived export | O(N) | O(N), interruptible plugin encoding |

The parsed-file cache lives in the host repository. Desktop revisions include device, inode, size, ctime and mtime at nanosecond resolution. Without reliable revisions, compare the source text before reusing parsed models. The partition index removes all changed groups before checking replacement IDs. A failed check clears it. Progress owns a separate lazy index per loaded journal. It invalidates whole affected exercise histories after edits so later PRs can change. Reloads and folder switches discard it. No global set-to-position map is needed for chart navigation. The editor knows the owning workout and searches its ordered sets.

## Verification and limitations

- `npm ci`, `npm run typecheck`, `npm run lint` and `npm run build` succeeded. With automatic migration enabled, `npm test` passed 150 tests, `npm run test:ui` passed all 39 cases and `npm run test:offline-chart` repeated four successfully. All 68 visual comparisons passed. A partial month arriving during an edit previously blocked updates to complete months on standalone. Both hosts now keep the draft and the last readable sessions for the incomplete month.
- The differential oracle compared every exercise across two generated 10k histories, both measurement systems, all six ranges, CLI reports, SVG renderer inputs and exact export bytes with the original revision. Sixty seeded mutation steps also checked incremental reports against recomputation.
- The migration suite verifies complete models, exact backups, conflicting IDs, malformed and changed records, dry runs, retries and interruptions from discovery through archival. [Upgrade and recovery](DATA.md#switch-to-monthly-csv) require a quiet vault. An older client can create conflicting JSON. Partial sync is reported and never merged automatically.
- Independent reviews covered the adapters, sync, codec, migration, benchmarks, charts and cache lifetimes. Corrections included retiring a replaced session ID, guarding reserved date keys, checking nested JSON conflicts and malformed UTF-8, and rechecking outputs around archival. Host tests caught draft refresh and legacy import compatibility regressions.
- The test environment uses installed Windows Obsidian 1.15.0, its simulated Android adapter path, Chromium and the standalone server. Live Sync, physical mobile devices and unclean power loss remain unverified. The server watcher may need a restart after replacing its entire watched directory. Use explicit refresh if notifications are missed.
