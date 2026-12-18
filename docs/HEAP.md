# Retained heap investigation

**Loading 100,000 sets once now retains 32.9 MB above the in-memory vault, down from 71.6 MB.** At 500,000 sets it retains 159.0 MB, down from 352.8 MB. This measures the Obsidian adapter and its repository in Node. It excludes the DOM, Chromium, and the standalone server's separate process.

## What the original 143 MB and 257 MB measured

The original [JSON run](bench/before.json) and [CSV run](bench/after.json) sampled the whole process after a forced collection near the end of an async benchmark. Repeating the CSV test reproduced [257.1 MB](bench/heap/original.json). Heap snapshots of the old runner at 100k sets showed why that number varied with storage format and compiler liveness.

* Both runs still held a loaded ledger and a second complete parse used to verify automatic export bytes. The CSV run also held the synthetic source workouts through the monthly grouping map on the async stack. There were 300,000 live set objects compared with 200,000 for JSON. The map belongs to fixture generation. The production reader never constructs it.
* The mock filesystem stores complete JS strings. The workout bodies themselves occupied 41.8 MB for JSON and 38.0 MB for CSV. The identical derived export occupied 20.5 MB and 40.9 MB respectively. A string can use two bytes per UTF-16 code unit even when its contents would fit in one. The test compares every output byte.
* The two CSV parses retained **506 decoded batch strings totaling 63.46 MB** in addition to the mock files. Quail 0.1.1 builds rows with slices of a decoded text buffer. On this V8 build, even one long-lived UUID slice kept the entire buffer reachable. The Unicode notes in the fixture made those buffers two-byte strings. No live ProgressIndex was found at that particular end-of-suite checkpoint.

These figures describe different object classes and ownership paths. They are not additive estimates of the 114 MB delta. The revised timing harness finishes fixture generation and the independent export check in separate functions so those stack frames can go away. It still verifies the full export. The end-of-suite number remains sensitive to compiler choices. Use the staged profile below for application comparisons.

## One live journal

All numbers are decimal MB of JS heap above the same process's populated MemoryVault, after two collections separated by event-loop turns. Each row is cumulative. The adapter, repository and index are used again after sampling. No export is created during these stages. The last row exercises all 96 reports without evicting any.

| Live objects | 100k before | 100k after | 500k before | 500k after |
| --- | ---: | ---: | ---: | ---: |
| Ledger and repository | 71.62 | 32.89 | 352.78 | 158.98 |
| Plus Progress index | 78.63 | 37.10 | 387.15 | 179.35 |
| Plus two reports | 80.69 | 39.16 | 397.05 | 189.25 |
| After browsing every exercise | 92.27 | 50.74 | 449.48 | 241.67 |

The [JSON revision](bench/heap/retained-f1b0a5f.json) used 37.31 MB and 185.51 MB at the loaded checkpoint. It had no persistent report index. Comparing its discarded reports with cached reports would be misleading. The [initial CSV implementation](bench/heap/retained-3314125.json) and [optimized CSV implementation](bench/heap/retained-after.json) both retained about 10.9 MB **total** after releasing the 500k fixture, adapter and reports. Both reported 13.1 MB of external memory throughout the loaded stages. WASM initialization happens while preparing the fixture. RSS can stay high after JS objects are collected.

## What changed

* At the CSV boundary the reader copies retained text by UTF-16 code unit, in bounded chunks for long notes. It shares exercise IDs, names, units and modes by exact value within one parse. It never pools mutable records, keys names by exercise ID or keeps a global string table. It bounds set counts against the actual rows before allocating session arrays.
* Separate loaded-stage snapshots at 100k showed 253 decoded batches (31.73 MB) before and zero after. Sliced strings occupied 9.53 MB before. Most are replaced by flat strings, including 6.53 MB of UUIDs and 2.88 MB of timestamps. Short strings fell from 7.81 to 1.37 MB. Snapshot capture itself affects later GC, so timing and checkpoint runs omit snapshots.
* A CPU profile showed time spent validating UTF-16 and converting timestamps to Dates and back. The reader uses native string validation where available and keeps the Unicode regex for older WebViews. A strict ISO check handles days 01–28. All other spellings, month boundaries, and extended years still use the exact Date round trip.
* Progress takes an exact-sized slice for each contiguous run of sets, appending later runs of the same exercise within a session. Single-workout days use one-element arrays. At 500k, index overhead dropped from 34.37 to 20.37 MB. Report caching, invalidation, set order and exact chart points are unchanged.

## Stress run and response times

The same [original runner before](bench/heap/original.json) and [after](bench/heap/original-after.json) the production changes retained **257.1 → 163.3 MB** at 100k and **1,086.1 → 596.0 MB** at 500k. This comparison includes the old harness artifacts on both sides. It explains why even the optimized 100k result can exceed the original 143 MB JSON figure while one loaded CSV journal uses less memory than JSON.

With the corrected harness on both revisions, [the seven-run sweep](bench/heap/comparison.md) measured 156.7 → 97.4 MB and 745.6 → 449.3 MB at the mixed-suite checkpoints. Peak process RSS across the full sweep fell from 4,314,732 to 2,966,676 KiB. GC time during the 500k stage fell from 2,992 to 1,910 ms. Results include fixture disk contents and exports in JS strings, plus data created by repeated repositories and full validation. See the [raw baseline](bench/heap/before.json) and [optimized run](bench/heap/after.json).

Times are median / p95 milliseconds over seven samples for adapter and disk and 20 samples for Chromium. A cold disk read starts with an empty application cache after writing the fixture, so OS caches are warm. The browser receives a preloaded journal over loopback on both revisions. Its timers run from dispatch through layout, excluding paint and input scheduling.

| Operation | 100k before | 100k after | 500k before | 500k after |
| --- | ---: | ---: | ---: | ---: |
| MemoryVault ingestion | 366 / 410 | 304 / 345 | 2323 / 2501 | 1689 / 2107 |
| Standalone cold read | 436 / 463 | 371 / 397 | 2234 / 2460 | 1790 / 1910 |
| Standalone warm read | 11 / 13 | 11 / 12 | 49 / 59 | 43 / 50 |
| Automatic export refresh | 447 / 520 | 384 / 483 | 2401 / 2870 | 2000 / 2157 |
| Open Progress | 10 / 14 | 8 / 12 | 11 / 14 | 11 / 15 |
| Switch exercise | 9 / 12 | 8 / 13 | 11 / 14 | 11 / 14 |
| Select a point | 1 / 1 | 1 / 1 | 2 / 2 | 2 / 2 |
| Choose 1Y | 7 / 10 | 7 / 9 | 22 / 25 | 23 / 28 |
| Choose Max | 28 / 36 | 25 / 34 | 134 / 182 | 141 / 164 |

The [browser baseline](bench/heap/ui-baseline.json) and [optimized run](bench/heap/ui-after.json) each made zero Progress API requests. Max still lays out every selectable SVG marker. The 500k median increased by 7 ms while p95 fell by 18 ms. This stress case remains over 50 ms. The timings do not establish native mobile performance. See also the [disk baseline](bench/heap/disk-before.json) and [disk results](bench/heap/disk-after.json).

The [separate parser comparison](bench/heap/parser-after.json) repeated all five layouts at 100k sets. Monthly validated Quail ingestion took 295 / 381 ms, Papa took 346 / 376 ms and per-workout JSON took 156 / 216 ms. Quail engine startup took 3.3 ms once. The 500k storage tests used the production monthly Quail path and checked automatic export bytes against a complete fresh read.

### Checking save latency

The seven-sample sweep showed slower 100k edits (50 → 57 ms median) and deletes (48 → 63 ms) despite faster 500k mutations. A separate 15-sample storage run at 100k in reverse order did not reproduce this. The [control](bench/heap/edits-before.json) and [optimized](bench/heap/edits-after.json) runs took 52 → 44 ms for edits and 54 → 45 ms for deletion. Edit p95 was 62 → 59 ms and delete p95 was 75 → 64 ms. Each still read three bodies, made 380 metadata calls and rewrote only one month. The unchanged original runner also showed faster edits and deletes. Global personal record checks and automatic export generation still scale with journal size. Treat small changes in elapsed time as inconclusive.

### Correctness checks

The differential oracle matched the pre-CSV implementation for two 10k histories, both measurement systems, all 96 exercise IDs, six date ranges, CLI reports, SVG inputs and exact export bytes. Added tests cover interleaved exercises after reindexing, timestamps across calendar boundaries, a surrogate pair split across copy chunks, leading BOMs in fields, historical name changes and a maliciously large set count. An independent review checked the production changes and flagged two issues in the profiler. It now reports one observation per stage and ignores generated snapshots in Git.

## Reproduce

Use the [benchmark setup](BENCHMARKS.md#reproduction) with Windows, Node 25.9 and Chromium 158 for the closest comparison. These measurements used a Core i5-12400. Run each command separately. Copy the same benchmark scripts into a checkout of `3314125` for the CSV control, or `f1b0a5f` for the legacy load. For the original mixed measurement use the unmodified `3314125` runner in both CSV revisions.

```powershell
npm run bench:memory -- '100000,500000'
node --expose-gc scripts/bench/run.ts all 1000,10000,50000,100000,500000 7
node --expose-gc scripts/bench/run.ts disk 1000,10000,50000,100000,500000 7
node --expose-gc scripts/bench/run.ts storage 100000 15
npm run bench:parser -- 100000 7
$env:SIZES = '100000,500000'
npm run bench:ui
Remove-Item Env:SIZES
```

For a local V8 snapshot use a separate invocation. Open the file in Chromium DevTools Memory and search for `record_v1workout_id` to find decoded batches, or `record_v1,workout_id` for mock file contents. Follow the retaining edges from the first kind to sliced strings and set objects. Snapshot files can include process state and should stay private. Capturing a large heap requires substantial additional RAM.

```powershell
$env:SNAPSHOT = 'loaded'
npm run bench:memory -- 100000
Remove-Item Env:SNAPSHOT
```

The available snapshot stages are `fixture`, `loaded`, `indexed`, `two`, `browsed` and `released`. Each profile takes one observation per stage. The CI comparison reports the 100k profile alongside timings without applying machine-dependent thresholds.
