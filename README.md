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
- Stars wander at individual, varying speeds. A passing wave briefly nudges some particles. Constellation links appear when you inspect a note. The field pauses when hidden and stays still with macOS Reduce Motion enabled.
- Open the upper-right menu for 2D or 3D, filters, the grid, stars, a wider date range, or Fit map. Drag the background to pan or orbit, and scroll to zoom.

## Storage

The desktop app saves each new document as a UTF-8 Markdown file named `YYYY-MM-DD@<id>.md` under `~/Documents/SpatialNotes`. Select a different directory using Choose notes folder in the options menu. Writes run in order and use same-directory temporary files with atomic replacement. Legacy `YYYY-MM-DD.md` scratchpads still open as individual entries. Editing one of those entries writes a separate document with the original line ID, which takes precedence on subsequent loads. The original daily file stays intact. Existing files are loaded when the workspace opens. External edits made while a file is open are not monitored.

For a browser-only preview, run `npm run dev` and open the Vite URL. This mode stores daily text in browser local storage. `npm run build` checks TypeScript and builds the web assets.

## Architecture

- `src/engine/semanticEngine.ts` defines the engine contract, data types, sample sentences, fixed constellation coordinates, and mock links. New sentences use deterministic placeholder positions. Replace the engine implementation at the workspace composition point to integrate a future backend.
- `src/storage.ts` parses Markdown and bridges desktop or browser persistence.
- `src/Map.tsx` combines accessible glass note buttons with Canvas 2D stars and SVG links. `src/Space3D.tsx` uses react-force-graph-3d, Three.js, and projected glass note buttons aligned with fixed, pickable sprites.
- `src-tauri/` contains the native dark overlay-titlebar window, macOS sidebar vibrancy, folder picker, and Markdown filesystem commands.
