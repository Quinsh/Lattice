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
