# Lattice

[Website and download for Apple silicon Macs](https://quinsh.github.io/Lattice/)

A local-first macOS notebook. Each Space has its own unbounded 2D canvas of Markdown notes and tasks.

## Build from source on macOS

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

- Use the Space name at the top left to switch Spaces or create one. Lattice reopens the last Space you used. Each translucent card previews one Markdown document. On the 2D plane, cards fit their text, wrapping at 40 characters and showing up to 10 lines. A trailing `...` on the last line indicates more text. Tasks have a checkbox mark.
- Press Enter on the plane or choose Write a note to start a draft. In the editor, Enter adds a line. Shift+Enter or Save note saves the draft and returns to the plane. ⌘Enter also saves. Clicking outside the editor, pressing Escape, or closing the page dismisses an empty draft and asks before discarding unsaved text.
- Click a card to read the whole document and choose Edit Markdown to revise it with the same save shortcut. Preview renders headings, paragraphs, lists, tables, and code blocks.
- Drag the background to pan in any direction. Scroll to zoom around the pointer. **Fit all notes** in the header fits visible cards to the window. It keeps fitting the layout until you pan, zoom, or drag a note.
- Click the top-center search bar or press **⌘F** (also **⌘K**). Type a word or sentence to rank all notes in the current Space by meaning. The right panel shows cosine similarity from −1 to 1, with the closest matches first. Hover over a result or press ↑ and ↓ to glide to the highlighted note. Enter opens it. Esc closes search and restores the previous view. Reduce Motion makes these transitions immediate. Search runs locally. Lattice discards the query when you close search or open a note. It saves no query history and leaves the canvas in place.
- Stars wander at individual, varying speeds. A passing wave briefly nudges some particles. Related notes attract via **settled gravity** into unbounded emergent constellations—a neighborhood grows naturally from connected notes rather than fixed cluster slots. Constellation threads appear when you hover, select, or drag a note. The field pauses when hidden and stays still with macOS Reduce Motion enabled.
- Drag any card to **pin** it. Every floating note follows its single strongest relevant pin, even when two scores are close. Dragging, fixing, or releasing a pin lets all visible floating notes settle again. Notes without a relevant pin stay free to group with other notes. Pinned cards show a subtle corner pin dot and remain fixed across reloads and cache rebuilds. Click **Auto place** in the header (or **Auto place pinned notes** in the options menu) to smoothly glide fixed king notes into a semantic equilibrium relative to each other while floating neighbors follow. Click the corner pin dot, `Alt+Click` a pinned card, or choose **Let float** in the note viewer to release a card back to settled gravity.
- Open the upper-right sliders button (`⌘,`) for **Settings** to customize **Node distance** (floating note spacing) and **King node distance** (equilibrium spacing between fixed king notes). Open the `⋯` menu for filters, the grid, stars, **Rebuild semantic cache**, or **Fit map**. Drag the background to pan, and scroll to zoom.
- **Settings → Erase all notes in this Space…** asks for confirmation and includes notes hidden by filters. On macOS the Markdown files and pin layout move to Trash together. In the browser preview erasure is permanent. The Space itself and other Spaces remain.

## Storage

The default **Space** reads all existing notes in the chosen notes folder, regardless of date. Dates remain part of the file names for compatibility. Additional Spaces live in `Spaces/<name>/` under the same folder. Each has separate notes, pins, capture order, and cache. Back up the whole folder, including its subfolders.

1. **Notes and authored layout (portable):** Each document is saved as a UTF-8 Markdown file named `YYYY-MM-DD@<id>.md` under `~/Documents/SpatialNotes` (or a folder chosen via **Choose notes folder…**). Alongside those Markdown files, `lattice-layout.json` stores capture order, manual drop coordinates, and pin state. Both use ordered writes with same-directory temporary files and atomic replacement. Legacy `YYYY-MM-DD.md` scratchpads still open as individual entries; editing one writes a separate document with the original line ID, which takes precedence on subsequent loads while leaving the original file intact.
2. **Semantic cache (rebuildable):** Embeddings, content hashes, and automatic positions are cached separately in OS app cache storage (`semantic-cache-<hash>.json`) on desktop, or IndexedDB (`lattice-cache`) in browser previews. Deleting or rebuilding the cache preserves every note and manual pin.

For a browser-only preview, run `npm run dev` and open the Vite URL. This mode stores each Space’s notes and layout in browser local storage. `npm run build` checks TypeScript and builds the web assets.

## Architecture

- [`docs/SEMANTIC_ENGINE.md`](docs/SEMANTIC_ENGINE.md) documents the semantic scoring formulas, Settled Gravity physics, two-tier persistence, embedding model trade-offs, and post-MVP roadmap.
- `src/engine/` implements the incremental semantic engine: `types.ts` (contracts and schemas), `embedder.ts` (`LocalHybridEmbedder` and `WebWorkerEmbedder`), `embeddingWorker.ts` (air-gapped ONNX worker bridge), `contextScorer.ts` (wikilinks, capture-order recipient pairing, shared references, `#tags`), `physics2d.ts` (`SpaceSimulation`, `seedPosition`, `resolvePairwiseCollisions`), and `semanticEngine.ts` (`LatticeSemanticEngine`).
- `src/layoutStore.ts` bridges portable `lattice-layout.json` and rebuildable semantic cache persistence across Tauri and browser storage.
- `src/storage.ts` parses Markdown and bridges desktop or browser note persistence.
- `src/spaces.ts` lists and creates Spaces. `src/SpaceMap.tsx` renders the canvas with measured cards, stars, drag-to-pin, and SVG threads.
- `src-tauri/` contains the native dark overlay-titlebar window, macOS sidebar vibrancy, folder picker, and atomic Markdown/layout/cache filesystem commands.
