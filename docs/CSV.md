# Workout CSV v1

See [Data and migration](DATA.md) for folder layout and recovery. This schema preserves the workout model. The separate `Exports/rep-journal.csv` resolves current names and escapes formula-like cells, so it cannot restore the original journal. Treat canonical files as plain text. Import all columns as text with spreadsheet formula evaluation disabled. Saving through a spreadsheet can change timestamps, round numbers or interpret user-entered text as a formula.

## Physical schema

Use UTF-8, comma delimiters and double quotes. Double a quote inside a quoted field. Writers terminate rows with LF. Readers accept CRLF or LF and a leading UTF-8 BOM. Embedded newlines, including CRLF, are part of the field. A blank optional measurement means absent. The character `0` records zero. Numbers use locale-independent decimal or scientific notation and the original JavaScript number precision.

The exact header fixes column order and CSV schema version. Unknown, extra, reordered or missing columns fail closed. Upgrade the software to support a new header before rewriting a file. The workout's own schema version remains independent.

Both the legacy migration and the CSV reader reject numbers that would change significant decimal digits when converted to the model's finite IEEE 754 binary64 values and written back. For example, `9007199254740993` cannot round-trip. Equivalent spellings such as `1.20e2` and `120` are interchangeable. Negative zero is preserved. Migration also rejects repeated JSON keys, malformed UTF-8, unpaired surrogates and unknown record fields. Keep a copy of the source and resolve such issues before retrying.

The logical paths `YYYY/YYYY-MM-DD.json`, `YYYY/YYYY-MM-DD-day.json` and `YYYY/YYYY-MM-DD-N.json` (numeric N) are reserved for that workout date. Before migrating, rename any mismatched legacy file to a unique non-date filename. This avoids a future collision when saving another month.

```csv
record_v1,workout_id,path,schema_version,date,created_at,notes,set_count,set_id,exercise_id,exercise_name,logged_at,warmup,reps,load_mode,load_value,load_unit,duration_seconds,distance_value,distance_unit,elevation_gain_value,elevation_gain_unit,zone_1_seconds,zone_2_seconds,zone_3_seconds,zone_4_seconds,zone_5_seconds,moderate_minutes,vigorous_minutes
```

All rows have 29 columns. Unused cells must be empty.

| Column | Meaning |
| --- | --- |
| `record_v1` | One of `workout`, `set`, `end`. |
| `workout_id` | Stable workout UUID on the workout and its sets. |
| `path` | Logical JSON path relative to Workouts. Preserves filename-based session and retry identity. |
| `schema_version` | Original workout schema, 1 or 2. |
| `date`, `created_at` | Local calendar date and UTC ISO creation timestamp. |
| `notes` | Exact workout notes, including empty text. |
| `set_count` | Number of following sets on a workout, total sets on the final row. |
| `set_id`, `exercise_id`, `exercise_name` | Stable set and exercise UUIDs and the historical exercise name. |
| `logged_at` | Optional UTC ISO timestamp. |
| `warmup` | Required flag, 0 or 1. |
| `reps` | Whole repetitions. |
| `load_mode`, `load_value`, `load_unit` | `weight`, `assistance`, `added` with original lb or kg amount, or `bodyweight` without amount or unit. All three blank for no load. |
| `duration_seconds` | Whole seconds. |
| `distance_value`, `distance_unit` | Original distance and unit (m, km, mi, yd, ft). |
| `elevation_gain_value`, `elevation_gain_unit` | Original elevation gain and unit (m or ft). |
| `zone_1_seconds` … `zone_5_seconds` | Nonnegative seconds. A missing zone is null. All five blank means no zone array. |
| `moderate_minutes`, `vigorous_minutes` | Independent nonnegative intensity readings. |

Writers order workouts by the shared chronological comparator. Each workout is followed by exactly its sets in original array order. The parent UUID catches sets moved across workout boundaries. Empty workouts have zero following rows. The mandatory `end` record catches a truncated file even after a complete workout. Count checks do not authenticate data or replace field-by-field migration verification. Keeping sparse cardio columns adds seven delimiters to ordinary set rows. A second table would need its own IDs and a protocol for coordinating writes and handling partial sync. Repeating each workout UUID costs 36 bytes per set but makes references explicit even after copying rows out of a file.

## Engine and offline build

[Quail CSV](https://vincentlaucsb.github.io/csv-parser/javascript/) ships the [C++ scanner and writer](https://github.com/vincentlaucsb/csv-parser/tree/master/javascript) as WebAssembly. Node imports `quail-csv`. The standalone browser delegates storage to its Node server. The Obsidian build resolves this import to `quail-csv/single`. This module embeds both engines and includes the Quail and fast_float MIT notices. The build disables the unused Emscripten network fallbacks, verifies the payloads and audits the plugin's executable JavaScript. No CDN, shared memory or isolation headers are required.

| Embedded binary | SHA-256 |
| --- | --- |
| scalar.wasm | `c655384021573965437887cd0643f0a6236e701caf5bc6c8ab77ebfb618ecec6` |
| simd.wasm | `addea1249eaaf368fcd6292569d5c4315d5a6ed9f458698a29987a3ffba11c6f` |

The lazy loader shares a pending promise and clears it after rejection. All production calls use synchronous in-memory parse and unparse after initialization. File and Blob operations can hold an instance busy across awaits, so the worker experiment uses its own engine. Parsing uses arrays with dynamic typing disabled. The codec converts only numeric columns, then applies the same domain validation as the JSON parser. An isolated UTF-16 surrogate cannot be represented losslessly in UTF-8 and blocks conversion. Both string and byte inputs are supported.

## Parser comparison

Run `npm run --silent bench:parser -- 100000 7` to emit JSON. The two arguments are set count and repetitions. The [recorded run](bench/parser.json) used Windows, Core i5-12400, Node 25.9.0, Quail 0.1.1 and Papa Parse 5.7.2. The benchmark used the published npm packages pinned in the lockfile. Papa is a benchmark and test dependency only.

Each case primes once, forces GC before and after the measured sequence and records nearest-rank median and p95 in milliseconds. With seven samples p95 is the maximum. Operations cover the **whole** 100k-set dataset in memory, without filesystem calls. Quail's first engine initialization after module import took 3.385 ms once. Raw parsing starts with existing strings or UTF-8 byte buffers, includes the bridge and JS output allocations and omits domain validation. Ingest starts with strings and includes model construction and validation. Both CSV writers include schema validation and row construction. Legacy JSON writing uses the previous pretty-print operation on existing objects. Each CSV layout is checked against every generated field using both parsers outside the timed loop.

| Workload, median / p95 ms | Legacy JSON | Quail CSV monthly | Papa CSV monthly |
| --- | ---: | ---: | ---: |
| String parse | 83.2 / 119.8 | 120.4 / 142.6 | 162.8 / 184.7 |
| Binary parse | — | 113.8 / 121.7 | — |
| Header-keyed records | — | 277.3 / 375.5 | — |
| Arrays to model alone | — | 200.6 / 214.6 | same converter |
| Ingest | 243.1 / 292.9 | 440.4 / 491.9 | 493.2 / 701.4 |
| Write | 61.1 / 79.7 | 620.6 / 689.1 | 957.3 / 1068.4 |

| Organization | Files | Bytes | Largest CSV rewrite, bytes | Quail ingest, median ms | Papa ingest, median ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| JSON per workout | 5,128 | 34,776,913 | — | — | — |
| CSV per workout | 5,128 | 20,892,703 | 6,226 | 457.1 | 488.2 |
| Monthly | 253 | 18,996,702 | 94,980 | 440.4 | 493.2 |
| Quarterly | 85 | 18,931,266 | 248,464 | 440.4 | 435.1 |
| Yearly | 22 | 18,906,633 | 921,385 | 452.6 | 439.0 |
| Consolidated | 1 | 18,898,425 | 18,898,425 | 451.6 | 444.6 |

Monthly storage removes 45.4% of canonical bytes and 95% of files. A single consolidated file buys another 98,277 bytes at a much larger rewrite and sync conflict cost. Yearly ingestion was slightly slower here and the largest update would be nearly ten times the size. JSON remains faster on CPU for this workload, especially on write. Reusing parsed data and limiting rewrites to the affected month matter more than changing parsers. Benchmark layouts run in a fixed sequence and background load varies. Repeat locally before drawing conclusions from small differences.

## Feedback for Quail

- In [heap profiles](HEAP.md) of 253 monthly files, keeping long fields from Quail 0.1.1 also kept 31.73 MB of decoded batches alive. To reproduce in V8, parse a large batch containing Unicode, keep only a 36-character ID from a row, drop the source and rows, then inspect the ID's parent after GC. The JS reader uses `text.slice(start, end)`. This is an engine-dependent retention cost. An optional owned-string mode or column-level string pooling would help consumers that keep rows alive. Rep Journal now detaches fields only as it builds the persistent model.

- An option to build only the synchronous browser path would remove unused worker glue and network fallback code. This would simplify offline audits and reduce plugin size. The default Node and single-file entry points share useful type declarations. A separate synchronous interface excluding Blob overloads would help keep shared instances free of asynchronous calls.
- Serial parsing of a 79,483-byte monthly Blob took 0.862 ms. Requesting two workers took 161.127 ms on first use, then 0.948 ms median. At 18.9 MB, two warmed workers took 102.895 ms compared with 161.393 ms serial and 158.794 ms on the first parallel call. These timings include dispatch, synchronization, transfer and result assembly. Leave monthly operations single threaded.
- Header-keyed records cost 2.3 times as much as arrays here. Binary input modestly improved monthly parsing. The vault already provides strings, so there is no reason to re-encode just to call the binary overload. Column-wise schema hooks could avoid creating millions of intermediate cells. Numeric emission directly into the writer could reduce JS string creation.
- Running all layouts, independent comparisons and worker trials reached 2,468,996 KiB process high-water RSS. This includes retained fixtures, both parsers, timing samples and worker buffers. It does not isolate parser memory. The raw file shows post-GC heap and external deltas for each repeated workload. After the seven ingest samples the heap changed by +8,896 bytes for JSON, +1,584 for monthly Quail and +27,016 for monthly Papa. These small differences can be noise. Negative deltas can reflect earlier objects being collected. Bounded batch iteration and a way to release grown WASM buffers could help constrained devices.
- Malformed quoting errors locate the start of a batch. A record and column number would speed manual repairs. No reproducible Quail corruption was found in the tested round trips. Browser tests cover offline Chromium. Native mobile memory limits and lifecycle behavior still need device testing.
