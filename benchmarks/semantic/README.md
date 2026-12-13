# Local semantic benchmark

Two independent synthetic Spaces were frozen at `6894a67` before candidate changes. Each contains 64 Markdown notes, 36 graded retrieval queries, 21 positive and 28 negative graph judgments, and 11 notes expected to remain isolated. The assignments reflect one author's intended use. They are small diagnostic examples with deliberate traps, including names, symbols, paraphrases, ambiguity, Korean, Traditional Chinese, translation, and a document longer than the embedding input limit. They do not represent a random sample or establish user satisfaction.

## Run

Use the same locked npm dependencies and local model as the app. The optional test runner uses Playwright and Chromium. Point `NODE_PATH` at a test installation of Playwright or make it available locally. `CHROMIUM_PATH` overrides the Playwright default browser binary. No browser profile or notes folder is needed.

```sh
node --test benchmarks/semantic/metrics.test.mjs
node benchmarks/semantic/run.mjs --split dev --repeats 3
node benchmarks/semantic/run.mjs --models fallback --split dev --details
```

Use `--source /path/to/checkout` to test another checkout with the same driver, installed dependencies and bundled assets. For example, archive `e02461b` to a temporary directory, link its `node_modules` and `public` to the corresponding directories here, and pass that directory to `--source`. The benchmark builds the selected engine and parser with Vite. It runs each repetition in a fresh headless Chromium context with external page requests blocked and uses a temporary loopback preview server. It fails if the selected model silently falls back, if worker output is malformed, or if quality metrics vary across repetitions. Only synthetic Markdown passes through the app's parser. Human-readable fixture labels are replaced by date and capture IDs before processing.

Use `--split held-out --repeats 3` only on a frozen baseline and a locked candidate. The runner does not expose per-query diagnostics for this split. Any later tuning needs fresh held-out judgments.

## Interpret

- Each query identifies direct matches (grade 2) and useful context (grade 1). Remaining documents are assumed irrelevant to that query. MRR uses the first positive rank. Precision divides by K, recall by the number of positives, and nDCG uses exponential gain and logarithmic rank discount. Scores are averaged across queries. Absolute precision is constrained by the small number of relevant notes. Intent slices are especially small.
- Only designated graph pairs contribute to false-positive counts or binary pair accuracy. The separate isolation count covers any edge incident on a marked singleton. Unjudged pairs are excluded from pair accuracy. The app has no general-purpose topic classifier.
- Index time includes initialization, embedding, graph, and headless settlement for the full Space. Warm time reloads a deserialized cache with the worker running. Edit time changes one note. Rebuild time regenerates all vectors with a warm worker. None includes Markdown parsing, Tauri disk access, or DOM rendering. The long note intentionally stresses variable-length batching.
- Times are medians across independent runs, except query p50/p95 which pool timed calls. Sub-millisecond calls may register at timer resolution. Peak RSS is the largest benchmark renderer sample at roughly 100 ms intervals on macOS/Linux, including WASM and browser overhead. Main-thread JS heap growth is sampled via Chromium after GC, with the live engine retained. RSS is approximate and may miss short peaks.
- Results record the SHA-256 of the judgments, quantized model, and WASM binary. The recorded baseline used `e02461b`, Node 25.9.0, Playwright 1.65.0, Chromium 153.0.8010.12, macOS 26.6.2, and an M5 Pro. Other development work was running, so small latency differences may be noise.

## Results and scaling

[Measured results and trade-offs](RESULTS.md) compare the original application with the frozen candidate. The harness uses the legacy fallback selector to invoke both versions through the same API. Check the returned `revision` field for the actual vector recipe. The WASM file is read from the installed ONNX Runtime distribution, matching the binary packaged for the app.

These separate Node scripts need the installed dependencies and a Node version capable of running the project's TypeScript directly. The cold graph script accepts `--source /path/to/checkout`, `--sizes`, `--cases` and `--repeats`. Use its defaults for the original revision. The deferred replay script requires the updated engine.

```sh
node benchmarks/semantic/graph.mjs --sizes 50,100,250,500,1000,5000 --repeats 3
node benchmarks/semantic/replay.mjs
```
