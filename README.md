# Lattice

[Website and download for Apple silicon Macs](https://quinsh.github.io/Lattice/)

Lattice is a local-first macOS notebook. Each Space has its own unbounded 2D canvas of Markdown notes and tasks. Drag a thought into place, let related cards gather around it, or write without organizing anything yourself.

## Build from source on macOS

Use a recent Node.js version with native TypeScript support, Rust stable and Xcode Command Line Tools. The current test environment uses Node 25.9 and Cargo 1.100.

```sh
npm ci
node scripts/download-model.mjs
npm run tauri dev
```

The optional model setup downloads six public files for the pinned quantized MiniLM revision and verifies their hashes. It reuses matching assets already under `public/models`. These files are ignored by Git. A build without them still works using the built-in local fallback. Neither backend needs a server, account or API key at runtime.

For a local app bundle, quit any running copy first. The app opens your usual notes folder.

```sh
npm run tauri -- build --bundles app
npm run check:offline
open src-tauri/target/release/bundle/macos/Lattice.app
```

The offline check verifies the MiniLM assets and both matching ONNX runtime files in the build. It intentionally fails on a fallback-only build. Distribution to other Macs requires a separate signing and notarization workflow.

## Capture and explore

Press **?** on the canvas to open the shortcut guide. Choose the current Space at top left to switch notebooks or create another one. Selecting the same Space reloads its files. If your last Space is unavailable on launch, reconnect the folder and try again, or choose a different Space explicitly.

| Action | How |
| --- | --- |
| Capture | Press **⌘N**, click **Write a note** or press Return on the background. |
| Save and keep writing | **⌘S** saves the current text. You can continue typing while it saves. |
| Save and return to the map | **⇧Return** or **⌘Return**. Escape asks before discarding unsaved text. While the first map loads, **Open saved note** returns to the latest capture. If the card lands outside a manual view, choose **Show** to center it. |
| Read or edit | Click a card. Use **⌘E** to switch between Markdown and Preview. **⌘B** and **⌘I** wrap selected text. Return continues a list. Return again on an empty item ends it. |
| Check tasks | In Preview, checking an item in a saved note saves it immediately. **⌘Z** and **⇧⌘Z** undo and redo checks in that preview. If you have an unsaved draft, the checks stay with the draft. In Markdown, **⌘Z** changes the text and **⌘S** saves it. |
| Link notes | Type **[[** and part of a title. Use the arrows and Tab or Return. Preview shows clickable links and backlinks. Accepted choices use the document ID and a readable alias so later title changes cannot redirect them. For an original daily journal line, Lattice adds a fingerprint after the ID. A changed or moved line leaves the alias inactive until the original returns. Handwritten title links still work. When typing a document ID yourself, match the filename’s capitalization. Archived links become plain text until restored. |
| Follow a reading path | **⌘[** and **⌘]** move back and forward in Preview. **Results** returns to the last search. |
| Find in a note | **⌘F** finds rendered text in Preview or literal Markdown while editing. Return and ⇧Return cycle through matches. Escape returns to the note. |
| Search a Space | **⌘F** on the canvas or **⌘K** in a note opens recent captures. Unsaved edits get a **Save and search** option. Type a query, move with ↑ and ↓, then press Return. Use straight or curly double quotes for literal text. A unique full title or unfinished title word can come first. Escape returns to the canvas or the saved note you searched from, including its caret and history. Choosing a result opens it in Preview. |
| Move around | Drag the background to pan. Scroll to zoom at the pointer. Arrow keys focus a card near the center and move between neighbors. With a card focused, use **[** or **]** to cycle through all visible cards. Use **⌘+** or **⌘−** to zoom and **⌘0** to fit the visible cards. Each Space remembers its last manual view. |
| Pin or release | Drag a card or press **P** on a focused card. Release with **P**, the pin dot, Option-click or **Let float**. Escape cancels a drag. |
| Rearrange pins | **Auto place** arranges the visible pins by similarity. **⌘,** opens spacing controls for the current Space. Older settings remain the default until you adjust each Space. With at least two visible pins, changing pinned note distance also moves them. **Undo** or **⌘Z** restores both positions and the setting while the control is visible, even during movement. |
| Archive or restore | Open a note and click Archive. Use **Undo** immediately or **⋯ → Archived notes** later. The Markdown stays in place. Wait for **Note restored** before reloading. |

The map fits visible cards until you pan, zoom or drag. Cards wrap at 40 characters and show up to ten lines. Hover or focus to see relationship threads. At very low zoom, cards shrink to softly colored shapes. Click the center of a tiny pinned card to open it. When zoomed out, pause over a card or focus it with the keyboard to read a full-size preview. Each floating note follows its strongest relevant pin. Drag a settled pin through open space to move its group together. When cards get close, Lattice adjusts their positions to make room. The **⋯** filters affect visibility. Hidden notes still keep their places and participate in gravity and search. A checklist starting with a task stays incomplete while any item remains open.

Search combines language-model similarity with literal and keyword matches. A unique full title takes priority. For a missing code such as GR-772, **No exact match** separates related suggestions from literal hits. A relevance score describes the ranking for this query. Search continues with literal matches while the engine warms up or rebuilds. Search and reading history stay in the current session. Archived notes have a separate view.

Generated link labels can use fullwidth punctuation to keep Markdown delimiters and operators visible inside the link. Ranked unquoted Space search treats those forms as equivalent. Use the displayed spelling for quoted text and Find.

Lattice respects Reduce Motion. Markdown source disables spelling and punctuation replacement to preserve literal code and prose. Preview blocks remote images. Following a supported external web or email link requires confirmation and hands it off to the default app.

## Your files and recovery

The default Space reads `~/Documents/SpatialNotes`, or the folder selected with **⋯ → Choose notes folder…**. Additional Spaces live in `Spaces/<name>/` below that folder. Back up the entire folder tree.

- **Authored data.** Each document is a UTF-8 `YYYY-MM-DD@<id>.md` file. Dates are part of the name, and notes from different dates share a canvas. `lattice-layout.json` stores capture order, pins, archive state and legacy line fingerprints. New files are private to the current user. Mac replacements preserve existing permissions and Finder tags. Hard links, resource forks or an ownership conflict can require a separate copy.
- **External edits.** Use **⋯ → Reload from disk** to see changes made in another editor. Saving checks the opened directory and prior contents. If a revision conflicts, the editor keeps your text for retry or **Save as copy**. A failed copy keeps its own destination for retry. If the folder remains unavailable, **Keep draft and close** checks the local draft before returning to the map. Reviewing another draft then cycles through the remaining entries. If you kept an Undo after a failed save and the map still shows that old text, reviewing it offers a separate copy until you reload from disk. Layout errors can temporarily disable pinning and archiving while leaving readable documents available.
- **Legacy journals.** Each nonempty line of a `YYYY-MM-DD.md` scratchpad opens as a card. Editing writes a separate numbered file and leaves the journal intact. If the saved row fingerprint cannot be verified, use **Save as copy** to keep your edit in a separate document. If lines move after their first fingerprint, review any affected rows. Restore the original line order and reload to recover the corresponding layout. Keep the layout with your journals and numbered files. A numbered note takes the place of a row, even when its earlier layout was lost. **⋯ → Original scratchpad lines** shows these rows, including those behind archived notes. **New draft** copies a row with its original Markdown. If a numbered file disappears and its corresponding journal line remains, the ID stays reserved so the original line cannot inherit the missing note’s pin or archive state. An interrupted first save can leave the same reservation. **Review originals** shows the expected filename and can start a separate draft. To resume using the saved layout, restore the missing file from a backup or finish the original sync, then reload. If the file never existed, you can put your recovered Markdown under that exact filename after confirming the destination is still empty. Space erasure is disabled while the original line has a missing revision warning.
- **Drafts.** Unsaved text is backed up in unencrypted local application storage on this device. On reopening a Space, review, save or discard a recovered draft. Additional drafts appear under **⋯ → Review next draft**. Only the owning editor clears a draft when you save or discard it. A crash just after saving can leave an identical hidden draft that may reappear as a copy if the file changes later. A different folder at the same path requires explicit review of a scoped draft and saves a separate copy. If the same Mac folder is reopened by a different path, use **Review next draft**. Older drafts without a folder identity may need the original path. When a draft lacks a matching fingerprint for a journal row, recovery offers a separate copy even if the words still match. A draft is not a backup of your notebook.
- **Derived data.** Embeddings, content fingerprints and floating positions are cached separately in the app cache as `semantic-cache-<hash>.json`. **⋯ → Rebuild semantic cache** regenerates the index and leaves authored data intact.
- **Erase.** **Settings → Erase all notes in this Space…** includes archived and filtered notes. On Mac, the recognized Markdown files and layout move to Trash together. Browser erasure is permanent. Other Spaces, unrelated files and unsaved drafts remain.

## Developer checks

```sh
npm test
npm run build
npx playwright install chromium --only-shell
npm run test:browser
(cd src-tauri && cargo test --locked && cargo check --locked && cargo fmt --check)
```

Set `CHROMIUM_PATH` to reuse an existing compatible headless Chromium executable. The browser suite uses synthetic, isolated profiles on loopback. For a manual browser preview run `npm run dev`. That preview stores authored data in the browser’s local storage and caches vectors in IndexedDB. Saving in the browser requires Web Locks or IndexedDB to coordinate tabs. If neither is available, the editor keeps your text open. Without IndexedDB the derived index stays in memory for the last Space only.

See the [semantic engine and layout guide](docs/SEMANTIC_ENGINE.md), [retrieval evaluation](benchmarks/semantic/RESULTS.md), [title navigation study](benchmarks/navigation/README.md), [spatial benchmark](benchmarks/spatial/README.md) and [interaction measurements](benchmarks/performance/README.md).

The [overnight engineering report](docs/overnight/FINAL_REPORT.md) includes a ten-step walkthrough, measured tradeoffs and release limitations. See the [before-and-after gallery](docs/overnight/GALLERY.md) for the map, writing, search and recovery flows. Run `node docs/overnight/review/render.mjs` to build a local interactive copy at `src-tauri/target/overnight/Lattice Review.html`.
