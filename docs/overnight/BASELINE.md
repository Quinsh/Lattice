# Starting point

e02461b, Apple M5 Pro, macOS 26.6.2 arm64, Node 25.9.0, npm 11.12.1, Cargo 1.100.1. Clean main before branch. 31/31 Node tests, 2/2 Rust tests, cargo check --locked, npm run build and a Tauri release app build (separate identifier) passed. Existing Lucide module directive warnings. Vite emitted 484.06 kB application JS and 548.41 kB worker JS. Tauri reported 42.20 MiB.

Production Chromium, disposable origin on loopback, Reduce Motion on, synthetic English, Korean and Traditional Chinese notes. Nine cards, 1240×800 except options and Spaces at 850×560. Baseline UI reported Xenova/all-MiniLM-L6-v2. See screenshots/before-*.png. Node tests alone exercise fallback.

Pre-existing failures include stale note replacement, corrupted layout replacement, draft loss on reload, preview dropping selection, blank save, tracking image request in browser, keyboard focus escaping panels, mixed model vectors on fallback, overbroad wikilinks and a Vite dev overlay for local ONNX modules.
