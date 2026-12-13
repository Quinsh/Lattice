# Performance measurements

This exercise runs locally on synthetic data. It starts a temporary loopback server, launches a new headless Chromium process and isolated profile per trial, and seeds only that profile. It refuses a run that cannot commit the expected number of MiniLM entries to IndexedDB. No personal Markdown files or desktop app state are used.

## Reproduce

Build each revision with identical MiniLM assets in `public/models/Xenova/all-MiniLM-L6-v2`. The original revision also needs the ONNX runtime in `public/ort`. Keep the outputs in separate directories, then run the same benchmark file against both outputs. Use a quiet machine on the same power setting and do not run the builds or benchmarks concurrently.

Playwright is a development dependency in the improved checkout. Install the matching browser shell or point CHROMIUM_PATH to an existing one.

```sh
npm ci
./node_modules/.bin/playwright install chromium --only-shell
node scripts/download-model.mjs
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

## Production browser comparison

[Baseline](baseline.json) at e02461b and [candidate](candidate.json) at 74c0677. Five sequential trials per size and build. Apple M5 Pro, Darwin 25.6.0, Node 25.9.0, Chromium 153.0.8010.12, quantized MiniLM. Times are medians in milliseconds. Small changes can reflect background load. Startup here measures elements in the DOM. The native and large-Space trials below use a later frame marker.

| Metric | 10 notes | 100 notes | 250 notes |
| --- | ---: | ---: | ---: |
| Fresh capture enabled | 39.3 → 53.1 | 51.4 → 56.9 | 57.6 → 60.7 |
| Fresh cards | 590.1 → 496.2 | 2295.6 → 1257.4 | 5541.8 → 2525.8 |
| Warm cards | 298.7 → 23.4 | 414.4 → 41.0 | 856.4 → 61.8 |
| Open to focus | 3.4 → 5.0 | 3.5 → 5.1 | 7.4 → 8.2 |
| Save to close | 2.8 → 11.6 | 8.0 → 12.1 | 18.0 → 25.7 |
| Save to card | 16.9 → 10.7 | 122.3 → 10.2 | 515.5 → 22.1 |
| Search options | 275.7 → 150.4 | 272.8 → 150.2 | 281.9 → 151.7 |
| Pan p95 frame gap | 16.7 → 16.7 | 16.8 → 16.7 | 16.8 → 16.8 |
| Pan renderer work | 63.4 → 81.5 | 81.1 → 102.0 | 124.8 → 132.7 |
| Idle renderer work, ms/s | 24.0 → 14.5 | 22.9 → 13.4 | 22.5 → 13.2 |

The editor can remain over an already mounted card while the save completes. The newer editor waits for storage confirmation before it closes. Capture enablement, focus, editor closure and pan CPU cost all moved in the wrong direction in these runs. Navigation to first options excludes the intentional camera pause. A separate [empty notebook run](first-capture.json) on Vite preview measured Shift+Return to a frame with a nonzero-width first card at 1,291.6 → 21.7 ms. Both runs confirmed MiniLM. Absolute first-capture times depend on the server and asset cache.

## Final code in Chromium

The [original e02461b](release-baseline.json) and [final 932d618](release-candidate.json) were rebuilt from clean archives and compared with the same local weights and installed runtime. The generated app directories matched the previously tested production builds byte for byte for each revision. Run `node benchmarks/performance/run.mjs dist 5 10,100,250` from the improved checkout with each build directory. All 15 baseline runs preceded the 15 candidate runs. Five separate headless Chromium processes per size and revision each loaded the Space, checked the committed neural cache, reloaded, panned, searched, saved and checked the resulting Markdown. Same hardware, browser, Node and viewport as above.

Medians in milliseconds except where labeled. An earlier search candidate and the final application have different timings. Keep these trials separate.

| Metric | 10 notes | 100 notes | 250 notes |
| --- | ---: | ---: | ---: |
| Fresh capture enabled | 45.8 → 53.9 | 51.1 → 57.4 | 57.6 → 61.0 |
| Fresh cards | 609.5 → 494.3 | 2,304.0 → 1,257.4 | 5,549.1 → 2,525.4 |
| Warm capture enabled | 15.3 → 19.6 | 20.1 → 26.4 | 30.1 → 31.0 |
| Warm cards | 305.6 → 22.7 | 414.1 → 40.6 | 853.3 → 63.0 |
| Open to focus | 3.9 → 5.5 | 5.5 → 4.7 | 7.8 → 6.9 |
| Save to close | 2.8 → 19.1 | 10.4 → 12.6 | 18.3 → 13.9 |
| Save to card | 24.6 → 18.0 | 123.1 → 10.5 | 522.5 → 10.6 |
| Search options | 277.9 → 151.9 | 272.7 → 151.1 | 280.2 → 152.7 |
| Pan p95 frame gap | 16.7 → 16.7 | 16.7 → 16.8 | 16.7 → 16.7 |
| Pan renderer work | 62.5 → 92.3 | 85.4 → 108.1 | 128.8 → 131.5 |
| Idle renderer work, ms/s | 21.2 → 14.7 | 25.6 → 13.8 | 25.0 → 14.0 |
| Warm JS heap sample, MiB | 6.8 → 9.3 | 19.1 → 16.7 | 18.4 → 8.2 |

The shorter wait for a full map, faster search options and lower idle renderer activity repeated across sizes. Opening for capture was a few milliseconds later and the same gesture consumed more renderer time. With ten notes the editor took longer to close. With 250 notes, closure ranged from 13.7 to 30.6 ms on the candidate. Three new cards appeared within 11 ms and two took around 26 ms. A DOM timestamp cannot indicate when the user actually saw the card. The heap sample is sensitive to garbage collection.

## Large Spaces

[Paired geometry and timing](large-space.json) with repeated topics, local fallback and Reduce Motion. The comparison starts at ecc6456, an intermediate revision with the reliable save path already in place. The second build is 74c0677. Three trials per size and build with a separate single-run check disabling workers. All 21 trials matched their size's initial and post-save geometry digests. Visible time runs through two frame callbacks after the busy state clears and the expected number of cards mount. The separate cache measurement waits for an IndexedDB transaction with the new layout signature. A zero long-task value means no qualifying entry was observed by Chromium.

| Notes | Startup to map | Longest startup task | Save to card set | Longest save task | Save to cache commit |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 500 | 331 → 340 | 178 → 0 | 83 → 36 | 0 → 0 | 139 → 181 |
| 1,000 | 735 → 639 | 369 → 61 | 156 → 60 | 98 → 0 | 175 → 256 |
| 5,000 | 8598 → 5424 | 2307 → 278 | 1035 → 223 | 783 → 130 | 1142 → 1052 |

The 5,000-note single-run control without workers still took 5,426 ms to the map and had a 279 ms longest startup task. This comparison includes changes to graph scoring, scheduling, rendering and layout. It does not isolate the worker as the cause. The DOM retains all cards for keyboard access. Large Space startup and cache serialization remain expensive.

```sh
node benchmarks/performance/first-capture.mjs dist 5
node benchmarks/performance/large-space.mjs dist 3 500,1000,5000
node benchmarks/performance/large-space.mjs dist 1 500,1000,5000 --no-worker
node benchmarks/performance/pan.mjs dist 3 1000 --compare
```

## Focused comparisons

These isolates used production Chromium builds except the pure scoring and placement probes. The JSON files retain the raw repetitions. See the corresponding timing definitions inside each runner.

- [Pan](pan.json) at 1,000 notes compares the same 74c0677 app with its normal viewport versus overriding just its box to use display contents. Over 45 moves, median renderer task time was 310.4 versus 1,524.3 ms, p95 gaps 16.7 versus 33.4 ms. The boxless control is a CSS experiment.
- [Drag](drag.json) from f281674 to 50f1f93 at 5,000 notes measured a 30-step held-card gesture at 6,230.5 → 658.4 ms, with frame gaps at p95 of 83.4 → 16.8 ms. There was no comparable gain at 1,000 where live gravity remains. At 1,500 or more, only the held card moves during the drag. See [settlement motion](motion.json) and the [spatial report](../spatial/README.md) for final positions and temporary intersections.
- [Idle](idle.json) from f4794b5 to d154612 reduced 22.6 decorative paints per second behind the editor to zero, with renderer work at 23.5 → 1.9 ms/s. On the active map it was 28.1 → 29.8 ms/s. No power or battery measurement.
- [Exact result navigation](search.json), a controlled change to 4a0458b. With 5,000 hits, Up from the first to the last took 147.8 → 21.0 ms and Back from the reader 169.3 → 62.3 ms. At 1,000 matches the next key took 20.2 → 29.8 ms. The visible selection and wheel tests include frame scheduling.
- [Writing](writing.json), isolated link probe reuse in b9ae40f. On a 114,892-character list, the next link query key took 61.0 → 18.0 ms. Opening the picker still took 64.2 → 63.8 ms. [Command tests](commands.json) around 1232ffe measured 5,000-note keyboard capture at 43.8 → 34.9 ms and reader opening at 57.5 → 47.9 ms.
- [MiniLM](graph-minilm.json) and [fallback](graph-fallback.json) scoring compare ecc6456 with 090b13a using the same vectors in each pair. At 5,000 notes, graph creation took 8,455.3 → 2,797.7 and 5,606.6 → 1,341.8 ms respectively. Vector generation is excluded. The [pin](pins.json) and [Auto place](placement.json) probes isolate exact assignment and cancellation on Node. See [the experiment log](../../docs/overnight/EXPERIMENTS.md) for methodology and tradeoffs.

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

### Larger Mac Space

[Five hundred notes](native-500.json) on the same machine using the same fixture generator and release probe, three repetitions per condition. Run `node benchmarks/performance/native.mjs e02461b 3c00fcf 500 3`. Every fresh launch submitted 500 texts. Warm launches submitted zero.

| Revision | Cache | Capture enabled | Cards | Frame callbacks |
| --- | --- | ---: | ---: | ---: |
| e02461b | Fresh | 382.7 | 13463.1 | 13734.3 |
| 3c00fcf | Fresh | 386.7 | 5723.5 | 5899.7 |
| e02461b | Warm | 404.2 | 3070.9 | 3327.9 |
| 3c00fcf | Warm | 400.5 | 500.1 | 690.0 |

The larger launch comparison shows a much earlier map with similar time to enabled capture. A fresh cache reached disk in 12,354.6 → 5,826 ms. The different revisions for the two sizes rule out using this table to estimate a scaling law.

### Final code on the Mac

[Twenty additional launches](native-release.json) compare the original and the final application code with 500 notes. Run `node benchmarks/performance/native.mjs e02461b 932d618 500 5`. Medians in ms across five launches per condition on the same M5 Pro. Each repetition alternates which build runs first. Both variants run fresh and then warm, using the same freshly restored synthetic files. Every fresh run requested 500 embeddings, every warm run requested zero, and every file matched its starting text after each launch.

| Revision | Cache | Capture enabled | Cards | Frame callbacks | Range for frame callbacks |
| --- | --- | ---: | ---: | ---: | ---: |
| e02461b | Fresh | 383.6 | 13,847.9 | 14,109.0 | 13,972.9–14,304.4 |
| 932d618 | Fresh | 378.8 | 5,903.2 | 6,086.1 | 6,053.5–6,164.0 |
| e02461b | Warm | 418.3 | 3,192.8 | 3,463.2 | 3,352.9–3,487.5 |
| 932d618 | Warm | 394.7 | 496.2 | 688.9 | 667.9–720.0 |

The median fresh cache write finished 12,693.8 → 6,004.8 ms after startup. The baseline rewrote its cache on every warm launch. No warm run of the new code rewrote its cache during the probe. Capture and map timings refer to distinct milestones. The frame interval excludes OS work before Rust main and ends at a callback, so a user timing a launch by eye can see a different duration.

### Subpixel text on the overview map

[Paired pan trials](miniature.json) use the regular production builds at 3c00fcf and 20bf333. Run `node benchmarks/performance/pan.mjs dist 5 5000` and repeat at 1000. The same script forces fallback and reuses one settled map for five gestures per build and size. Each trial resets the camera to Fit and delivers 45 pointer moves through Playwright.

| Notes | Gesture elapsed | Renderer task time | p95 frame gap |
| ---: | ---: | ---: | ---: |
| 1,000 | 749.9 → 748.6 ms | 291.9 → 296.4 ms | 16.7 → 16.8 ms |
| 5,000 | 3,276.3 → 1,540.4 ms | 2,898.0 → 1,178.6 ms | 66.7 → 16.8 ms |

At 5,000 notes the effective type size was 0.42 CSS px. Each card now draws its footprint with a muted group tint below one CSS pixel per em. The map retains each measured button, its accessible name, pointer target, pin and readable preview. Simple promotion of the whole transformed plane to a graphics layer was much slower in the exploratory comparison. The p95 figure describes animation callbacks, and does not imply the browser painted a different pointer position on every frame. There was no comparable benefit in the 1,000-note fixture.

### Large Spaces with the actual model

[Scale trials](neural-scale.json) repeat the production browser harness three times per size on `3c00fcf` and `cc035f7`. Reproduce with `node benchmarks/performance/run.mjs dist 3 1000,5000`. Both revisions already include the main graph and layout optimizations. These are intermediate builds, and more than the miniature rendering changed between them. Each trial checks that a new process builds every vector and a reload submits zero documents for inference.

| Median, milliseconds unless given | 1,000 notes | 5,000 notes |
| --- | ---: | ---: |
| Fresh capture enabled | 76.3 → 78.1 | 148.8 → 148.5 |
| Fresh card elements | 8,979.6 → 8,959.6 | 48,448.0 → 48,452.5 |
| Warm card elements | 295.0 → 324.3 | 6,311.5 → 4,434.0 |
| Capture click to typing focus | 15.7 → 15.7 | 48.4 → 59.9 |
| Save to editor closed | 45.6 → 46.4 | 122.2 → 115.6 |
| Save to new card element | 32.4 → 33.4 | 74.6 → 68.9 |
| Search input to first options | 151.7 → 151.5 | 166.4 → 167.3 |
| Pan renderer task time | 330.1 → 321.1 | 2,920.6 → 1,132.7 |
| Pan p95 frame gap | 16.7 → 16.7 | 66.7 → 16.8 |
| Warm JS heap, MiB | 49.5 → 49.6 | 47.6 → 111.9 |

The pan result repeats the pattern on the fallback fixture. Large fresh indexes still take time. During that wait the app allows writing, opening the most recent save and browsing or searching the text.

The large warm timings and memory samples need more investigation. The third 5,000-note candidate run took 6,264.9 ms and used 47.7 MiB. The other two took 4,392.1 and 4,434.0 ms, both around 112 MiB. Garbage collection was uncontrolled. These are point samples of Chromium's JS heap, with no inference about total app memory or WKWebView. At 1,000 notes warm startup was slightly slower. At 5,000 notes entering the editor was slower.

### Rebuilding links after an edit

[Node trials](wikilinks.json) compare `78a1e92` with `177f279`. Use `node benchmarks/performance/wikilinks.mjs /path/to/checkout 5` on each revision with dependencies present. Each case parses the fixture and builds its link index once, then edits one file five times. The harness checks reuse of all unchanged note objects, total outgoing links and that both directions reference the revised note. The table covers parsing and link indexing only. It excludes disk, React, worker inference and layout.

| Fixture | Initial sample, ms | Median single edit, ms |
| --- | ---: | ---: |
| 500 longer documents with ID links | 284.66 → 168.46 | 114.64 → 2.35 |
| 1,000 longer documents with ID links | 508.32 → 286.21 | 226.91 → 4.27 |
| 5,000 short plain documents | 95.76 → 98.64 | 5.34 → 5.01 |
| 5,000 short documents with ID links | 229.62 → 128.92 | 112.96 → 6.59 |
| 5,000 short documents with title links | 231.86 → 115.66 | 117.06 → 7.04 |
| 5,000 distinct missing targets | 299.80 → 113.47 | 181.78 → 7.30 |

The storage parser retains each note’s raw target strings in a weak map. The resolver checks source equality and resolves every target again against current Space membership. A sorted title range limits the work for each unresolved prefix. This preserves ambiguity after a rename, archive or original row change.

[End-to-end trial with MiniLM](linked-space.json) uses the same longer documents, eight formatted list paragraphs and one stable-ID link per note. Run `node benchmarks/performance/run.mjs dist 3 1000 linked` against `1926c13` and `177f279`. The only app change between these builds is link indexing. Each trial starts fresh, waits for a complete neural cache, reloads, searches for Fieldwork 7 and captures one additional short note. The browser simulates a Space with localStorage. It excludes native filesystem time.

| 1,000 linked notes, median of three trials | Before | After |
| --- | ---: | ---: |
| Fresh capture enabled | 504.3 ms | 320.3 ms |
| Fresh card elements | 66.39 s | 66.18 s |
| Warm card elements | 890.1 ms | 685.7 ms |
| Save to editor closed | 250.0 ms | 54.8 ms |
| Save to added card element | 234.7 ms | 41.8 ms |
| Search to initial options | 168.0 ms | 168.2 ms |
| Warm JS heap sample | 65.2 MiB | 71.4 MiB |

The edit improvement survives the full app path. First indexing remains dominated by the longer model inputs. All three control trials preceded the three candidate trials. The machine also ran development tasks during these long trials, so small differences are inconclusive.
