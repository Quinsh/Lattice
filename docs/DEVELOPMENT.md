# Developing Lattice

Start with the [macOS setup instructions](../README.md#build-from-source). The desktop app uses Tauri, Rust, React and TypeScript. Its local search pipeline runs in a worker.

## Run a browser preview

Use `npm run dev` and open the local URL printed by Vite. The browser preview stores notes in browser storage, separate from your Mac notebook. Use a fresh browser profile and sample notes for experiments.

Saving requires Web Locks or IndexedDB to coordinate tabs. If both are unavailable, the editor keeps your text open. Without IndexedDB the derived index stays in memory for the last Space only.

## Build a local Mac app

Quit any running copy first. The app opens your usual notes folder.

```sh
npm run tauri -- build --bundles app
open src-tauri/target/release/bundle/macos/Lattice.app
```

For local neural search, run `node scripts/download-model.mjs` **before** building. It downloads six files for a pinned quantized MiniLM revision, verifies their hashes and reuses matching files under `public/models`. Git ignores these assets.

After building, `npm run check:offline` verifies the model and both ONNX runtime files in `dist/`. It intentionally fails on fallback-only builds. Distribution to other Macs needs a separate signing and notarization workflow.

## Run checks

```sh
npm test
npm run build
npx playwright install chromium --only-shell
npm run test:browser
(cd src-tauri && cargo test --locked && cargo check --locked && cargo fmt --check)
```

The browser tests use isolated profiles and synthetic notes on loopback. Set `CHROMIUM_PATH` to reuse a compatible headless Chromium executable. For website changes, run `npm run build:site` and `node --test tests/browser/pages.test.mjs`.

## Benchmarks

- [Semantic engine and layout](SEMANTIC_ENGINE.md)
- [Retrieval quality](../benchmarks/semantic/RESULTS.md) and [title navigation](../benchmarks/navigation/README.md)
- [Spatial stability](../benchmarks/spatial/README.md) and [interaction performance](../benchmarks/performance/README.md)

The [engineering report](overnight/FINAL_REPORT.md) includes a walkthrough, measured tradeoffs and release limitations. The [comparison gallery](overnight/GALLERY.md) covers the map, writing, search and recovery flows. Run `node docs/overnight/review/render.mjs` to build an interactive copy at `src-tauri/target/overnight/Lattice Review.html`.
