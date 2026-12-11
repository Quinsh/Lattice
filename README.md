# Lattice

A local-first macOS daily scratchpad with a spatial map of individual thoughts and tasks. The first launch populates an empty default workspace with 38 sample entries across nine days and four constellations.

## Run on macOS

Install a current Node.js LTS version (22.12 or later), Rust stable via rustup, and Xcode Command Line Tools. From this directory run:

```sh
npm ci
npm run tauri dev
```

Build the release application:

```sh
npm run tauri build
open src-tauri/target/release/bundle/macos/Lattice.app
```

The release build produces a local app bundle. Distribution on other Macs requires your own signing and notarization setup.

## Capture and explore

- The canvas opens on the selected day's notes. Each translucent card previews one Markdown document. On the 2D plane, cards fit their text, wrapping at 40 characters and showing up to 10 lines. A trailing `...` on the last line indicates more text. Tasks have a checkbox mark.
- Press Enter on the plane or choose Write a note to start a draft. In the editor, Enter adds a line. Shift+Enter or Save note saves the draft and returns to the plane. ⌘Enter also saves. Clicking outside the editor, pressing Escape, or closing the page dismisses an empty draft and asks before discarding unsaved text.
- Click a card to read the whole document and choose Edit Markdown to revise it with the same save shortcut. Preview renders headings, paragraphs, lists, tables, and code blocks.
- In 2D, the arrows beside the date move through calendar days, including empty days. Days occupy seven columns, Sunday through Saturday, with each successive week on the row below. Choose Month to see the full plane and select a cell to open its day. In the month overview the arrows change months. Crossing a month boundary takes the camera through the current plane toward the next, with radial star motion conveying depth. Reduce Motion makes navigation immediate. Click the date to open history. Press ⌘K to search across days.
- Stars wander at individual, varying speeds. A passing wave briefly nudges some particles. Related notes attract via **settled gravity** into unbounded emergent constellations—a neighborhood grows naturally from connected notes rather than fixed cluster slots. Constellation threads appear when you hover, select, or drag a note. The field pauses when hidden and stays still with macOS Reduce Motion enabled.
- Drag any card to place and **pin** it as a fixed king note at a chosen spot; unpinned neighbors nudge clear without overlapping. Pinned cards show a subtle corner pin dot and remain fixed across reloads and cache rebuilds. Click **Auto place** in the header (or **Auto place pinned notes** in the options menu) to smoothly glide fixed king notes into a semantic equilibrium relative to each other while floating neighbors follow. Click the corner pin dot, `Alt+Click` a pinned card, or choose **Let float** in the note viewer to release a card back to settled gravity.
- Open the upper-right sliders button (`⌘,`) for **Settings** to customize **Node distance** (floating note spacing) and **King node distance** (equilibrium spacing between fixed king notes). Open the `⋯` menu for 2D or 3D, filters, the grid, stars, a wider date range, **Rebuild semantic cache**, or **Fit map**. Drag the background to pan or orbit, and scroll to zoom.

## Storage

Lattice uses a two-tier storage model:

1. **Notes and authored layout (portable):** Each document is saved as a UTF-8 Markdown file named `YYYY-MM-DD@<id>.md` under `~/Documents/SpatialNotes` (or a folder chosen via **Choose notes folder…**). Alongside those Markdown files, `lattice-layout.json` stores capture order, manual drop coordinates, and pin state. Both use ordered writes with same-directory temporary files and atomic replacement. Legacy `YYYY-MM-DD.md` scratchpads still open as individual entries; editing one writes a separate document with the original line ID, which takes precedence on subsequent loads while leaving the original file intact.
2. **Semantic cache (rebuildable):** Embeddings, content hashes, and automatic positions are cached separately in OS app cache storage (`semantic-cache-<hash>.json`) on desktop, or IndexedDB (`lattice-cache`) in browser previews. Deleting or rebuilding the cache preserves every note and manual pin.

For a browser-only preview, run `npm run dev` and open the Vite URL. This mode stores daily text and layout in browser local storage. `npm run build` checks TypeScript and builds the web assets.

## Architecture

- [`docs/SEMANTIC_ENGINE.md`](docs/SEMANTIC_ENGINE.md) documents the semantic scoring formulas, Settled Gravity physics, two-tier persistence, embedding model trade-offs, and post-MVP roadmap.
- `src/engine/` implements the incremental semantic engine: `types.ts` (contracts and schemas), `embedder.ts` (`LocalHybridEmbedder` and `WebWorkerEmbedder`), `embeddingWorker.ts` (air-gapped ONNX worker bridge), `contextScorer.ts` (wikilinks, capture-order recipient pairing, shared references, `#tags`), `physics2d.ts` (`DaySimulation`, `seedPosition`, `resolvePairwiseCollisions`), and `semanticEngine.ts` (`LatticeSemanticEngine`).
- `src/layoutStore.ts` bridges portable `lattice-layout.json` and rebuildable semantic cache persistence across Tauri and browser storage.
- `src/storage.ts` parses Markdown and bridges desktop or browser note persistence.
- `src/Map.tsx` and `src/CalendarMap.tsx` combine measured glass note cards, Canvas 2D stars, live drag-to-pin, and SVG constellation threads; `src/Space3D.tsx` uses `react-force-graph-3d`, Three.js, and projected glass note buttons.
- `src-tauri/` contains the native dark overlay-titlebar window, macOS sidebar vibrancy, folder picker, and atomic Markdown/layout/cache filesystem commands.
