# Progress performance

The shared journal now opens Progress from the loaded ledger in both hosts. Opening a workout still selects its chart point and expands its session. For long histories use **Show older sessions** or **Show newer sessions** to extend the list in groups of 50. The first group includes the requested workout. The charts, PRs, reports and exports always include the full applicable history.

## What changed

Previously each picker or report requested another repository read (HTTP in standalone), rebuilt the exercise catalog and session numbering, scanned the ledger for sets and personal records, then formatted and mounted every history row. At 100k sets, Bench Press created 1,691 session cards plus every nested set row. The browser alone took around a second to open Progress even with vault reads removed. Chart navigation already changed only the selected marker and detail. The Svelte plan view and chart WASM initialization were outside the repeated selection path.

- The first Progress request groups the loaded snapshots into chronological exercise sessions, stores workout IDs and dates, and resolves missing exercise notes from the latest recorded name. The picker keeps the same aliases, tags, overrides and archived choices. Searching within the picker scans the catalog, independent of history size.
- A report computes records oldest first and retains set order. It shares the calculations and formatting used by the standalone report endpoint and CLI. Formatted results, weekly summaries and trends are cached per viewed exercise until invalidated. The app still formats the full exercise on its first query. DOM work starts with one page of summaries and the selected set list. Other cards populate on first expansion. No permanent cache or background worker is needed.
- A saved workout replaces the previous session at its logical path, even when another writer replaced its ID during entry. The index invalidates every affected exercise's whole timeline and any other reports sharing a day whose numbering may change. This recalculates later PRs on demand. The log's independent PR verification can still scan the full ledger. Local exercise saves rebuild the catalog and clear reports. Changing the measurement system clears converted reports. A vault reload, external workout merge or switched journal replaces the index. A full reset waits for active drafts before refreshing.
- The hosts retain their report APIs for explicit requests. The interactive screen never requests them. A watcher, save, initial WASM load or automatic export can still do independent I/O. Explicit refresh remains necessary when the host misses a filesystem event.
- Date ranges use binary search over ascending ISO dates and include all same-day sessions. Each range or width change draws a fresh SVG with exact markers. Old asynchronous draws cannot overwrite a later range or disposed screen. A weak marker map resolves click targets. Previous and Next reuse geometry and only update selection state, button availability and live detail text. No interpolation or downsampling is applied.

## Cost model

N counts sets, W workouts, E exercises, H sessions for one exercise, S its sets, K visible points and B the largest set count in any workout. Comparisons between same-day workouts can examine B timestamps. The table treats ordinary workout size and same-day session counts as bounded.

| Operation | Before | Now |
| --- | --- | --- |
| Index construction for Progress | None | O(N + W log W + E log E) once on demand |
| Selected exercise lookup | O(E) | O(1) |
| History and PRs on first selection | O(N + W log W) | O(S + H log H) including trend ordering |
| Repeat report data | Full report computation | O(1) |
| Initial history DOM | O(S + H) | O(min(H, 50) + B) |
| Date-range extraction | O(H) | O(log H + K) |
| SVG generation | O(K) | O(K) |
| Exact marker lookup | O(K) | O(1) |
| Previous or Next | O(1) | O(1) |
| Local save, Progress portion | No retained index | Reorder touched histories, update day and catalog |
| Exercise, workout and date maps | Day log indexed separately | O(1) lookup, day order within the date |
| Edit set in its workout | O(B) | O(B) |

The existing editor receives the owning workout and needs ordered sets to apply changes. A second global map of every set would add memory and update work without accelerating chart navigation. The new index retains references grouped by workout and exercise, plus formatted strings for visited exercises. Its worst-case space is O(N + W + E). External merges favor a fresh lazy index because multiple files can change together.

## Browser measurements

The [baseline](bench/ui-before.json) and [new run](bench/ui-after.json) used Chromium 158 headless on Windows, Core i5-12400, Node 25.9.0 and a 1280 × 900 CSS viewport. Values are median / p95 milliseconds across 20 repetitions, nearest rank. A zero means below timer resolution. Each iteration opens the previous report from Today, opens the picker, alternates Bench Press and Back Squat, chooses Max, clicks the middle point, moves both directions, restores 1Y and expands a history card.

| Sets | Open before | Open after | Switch before | Switch after | Max before | Max after |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 12 / 17 | 7 / 10 | 10 / 15 | 7 / 12 | 3 / 4 | 2 / 3 |
| 10,000 | 39 / 47 | 12 / 15 | 40 / 49 | 11 / 15 | 6 / 9 | 5 / 6 |
| 50,000 | 310 / 370 | 13 / 15 | 316 / 392 | 12 / 15 | 21 / 30 | 20 / 26 |
| 100,000 | 1076 / 1385 | 12 / 16 | 1061 / 1359 | 11 / 18 | 39 / 66 | 39 / 45 |

| 100,000 sets | Before | After |
| --- | ---: | ---: |
| Open picker from report | 33 / 43 | 5 / 6 |
| Restore 1Y | 19 / 26 | 8 / 10 |
| Select point | 1 / 2 | 1 / 1 |
| Previous | 2 / 2 | 1 / 1 |
| Next | 1 / 2 | 1 / 1 |
| Expand history | 10 / 12 | 1 / 2 |
| Progress requests in full run | 62 | 0 |
| Initial page to navigation, single observation | 826 | 834 |
| First picker including index, single observation | 31 | 36 |
| First exercise including charts, single observation | 1126 | 96 |

[At 390 × 900](bench/ui-narrow.json) the new screen opened in 11 / 14 ms and switched in 9 / 13 ms. Max took 27 / 37 ms. In the [dominant workload](bench/ui-hot.json) the first chart took 155 ms and Max reached 98 ms p95. That workload alternates a very rare and a very frequent exercise. Its 8 ms median hides the cost of rendering thousands of selectable SVG markers on the frequent exercise. The 1Y control reached 18 ms p95. Retaining every exact marker takes priority over the 50 ms stress target. A provisional desktop target for first selection on an ordinary ledger is 150 ms. Native mobile targets require device measurements.

### Reproduce

The [heap follow-up](HEAP.md) uses a loopback fixture for journal data. This avoids sending the 500,000-set response as a single browser automation message. The original browser timings below used request interception for the same generated ledger.

Run npm ci, install Playwright Chromium and run npm run bench:ui. Set SIZES to a comma-separated list, RUNS to a repetition count, WIDTH for viewport width or DOMINANT=1 for the stress distribution. For the baseline, copy scripts/bench-ui.ts and scripts/bench/generate.ts into a separate checkout at f1b0a5f with its dependencies installed.

Playwright starts the actual standalone server over a temporary empty vault. It supplies generated journal data over intercepted HTTP, suppresses unrelated file notifications and responds to any Progress endpoint calls using the revision's own report code. The browser clock uses the final workout day. Cold page time includes asset building, HTTP interception and transfer. Storage and exports are [measured separately](BENCHMARKS.md). First chart timing includes renderer loading. Warm timers run from DOM event dispatch through both completed SVGs or the relevant DOM update and a forced layout. They exclude browser input scheduling, scrolling to controls, painting, compositing and idle wait for vsync. Distinct operations start on separate animation frames. These are elapsed latencies, including asynchronous waits, rather than direct long-task or GPU measurements. The harness checks SVG identity across point navigation. The Playwright UI suite additionally exercises keyboard input and live file changes in the installed desktop fixture. Narrow browser viewports provide no evidence about native mobile performance.
