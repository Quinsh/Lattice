# Production browser benchmark

This exercise runs locally on synthetic data. It starts a temporary loopback server, launches a new headless Chromium process and isolated profile per trial, and seeds only that profile. It refuses a run that cannot commit the expected number of MiniLM entries to IndexedDB. No personal Markdown files or desktop app state are used.

## Reproduce

Build each revision with identical MiniLM assets in `public/models/Xenova/all-MiniLM-L6-v2`. The original revision also needs the ONNX runtime in `public/ort`. Keep the outputs in separate directories, then run the same benchmark file against both outputs. Use a quiet machine on the same power setting and do not run the builds or benchmarks concurrently.

Install Playwright in a disposable directory if it is not already available. The app's production dependencies are unaffected.

```sh
bench_tools=$(mktemp -d)
npm install --prefix "$bench_tools" playwright@1.65.0
"$bench_tools/node_modules/.bin/playwright" install chromium --only-shell
export PLAYWRIGHT_PATH="$bench_tools/node_modules/playwright"
npm run build
node benchmarks/performance/run.mjs dist 5 10,100,250 > /tmp/lattice-perf.json
```

`CHROMIUM_PATH` optionally specifies an existing headless Chromium executable. Arguments are the production directory, repetition count and comma-separated collection sizes. JSON output includes version information, individual results and medians. Use the same Node and Chromium versions for comparisons.

## What is measured

- Fresh and warm startup measure time from browser navigation to an enabled Write button and the full set of card elements, using a DOM mutation observer. Warm reload follows a confirmed cache write and retains the HTTP cache. Neither measure includes browser launch, the physical paint or the native Tauri startup path.
- Open-to-focus measures click dispatch to focus on the text area. Save-to-close and save-to-card measure Shift+Enter dispatch to editor closure and to the appearance of the new card. The script also verifies persisted browser Markdown. These times exclude subsequent animation and derived cache writes.
- Search measures the input event for “train tickets” through the first options appearing, including the product's debounce. This measures responsiveness, independent of ranking quality.
- Pan measures animation-frame gaps (95th percentile within each trial) and Chromium's renderer task time for a 45-step pointer drag over the background. It verifies a camera transform change. The frame gaps include the headless browser's refresh interval.
- Idle renderer task time is sampled over 600 ms with the starfield enabled, then normalized to one second. Warm JavaScript heap is a single renderer snapshot without forced garbage collection. These are noisy diagnostics and do not measure whole-process CPU, native memory, worker heap or energy.
- All trials use a 1240×800 viewport with motion enabled. The same ten English, Korean and Traditional Chinese templates repeat with distinct numeric suffixes. These intentionally dense topics stress repeated relationships. They do not represent a natural distribution of user notes.

The original `baseline.json` was produced using the production build of `e02461b`. Other local work was in progress during development, so small differences may reflect machine load. The benchmark is an interactive workflow check, not a pass/fail performance gate.

## Native startup on macOS

The [native probe](native.mjs) builds two temporary Tauri release apps from Git archives with random bundle identifiers. It directs both the default and selected notes folder and the cache to a synthetic fixture. Each paired repetition runs both revisions, alternating their order. A fresh launch starts without a semantic cache. A warm launch starts a **new process** on the same disk data. This does not purge OS file caches, nor does it create a new WebKit profile for each trial. Every pair verifies the original Markdown, derived entry count, 384-D MiniLM vectors, positions and expected embed requests (100 fresh, zero warm).

Run from a checkout with matching dependencies, the six pinned model files and a primed offline Cargo cache. The old revision needs the ignored public runtime directory. If it is missing, populate a disposable checkout with the locked runtime first.

```sh
mkdir -p public/ort
cp node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded* public/ort/
node benchmarks/performance/native.mjs e02461b 74c0677 100 5 > /tmp/lattice-native.json
```

[Raw times](native.json) are from an Apple M5 Pro, Darwin 25.6.0. Medians of five launches per condition, in milliseconds from entering Rust main through receipt of a small IPC message. Cards are measured when the full set exists, is visible to CSS and the map is no longer marked busy. The frame column waits for two animation callbacks after that point. This includes IPC overhead and does not measure display hardware or time before main.

| Revision | Cache | Capture enabled | Cards | Frame callbacks |
| --- | --- | ---: | ---: | ---: |
| e02461b | Fresh | 367.1 | 2839.9 | 2929.2 |
| 74c0677 | Fresh | 344.6 | 1793.2 | 1835.7 |
| e02461b | Warm | 377.5 | 890.4 | 979.1 |
| 74c0677 | Warm | 371.8 | 400.5 | 439.9 |

The new map can display before the cache flush. Fresh cache persistence took 2,786.3 → 1,894.5 ms from startup. No warm run at 74c0677 rewrote a cache before the probe exited. Timing hooks exist only in temporary copies.
