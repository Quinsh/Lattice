# Lattice overnight engineering report

December 13, 2026 · Apple M5 Pro · macOS 26.6.2 · arm64

## Executive summary

This branch keeps the 2D canvas and the existing local MiniLM model. It changes how Lattice protects writing, how the map settles, and how a person finds their way from one thought to the next. The most consequential problems were silent stale writes, a Quit path that bypassed draft protection, links that changed meaning and small actions that moved unrelated cards.

- **Drafts survive ordinary Quit.** A stale edit now stays open. You can save a separate copy, retry or keep a verified local draft. If a Space goes missing you can reconnect it or choose another one.
- **The map is more stable.** In isolated Mac builds with 500 synthetic notes, median time from Rust startup to two animation callbacks after the cards were ready dropped from 14.11 to 6.09 seconds fresh and from 3.46 to 0.69 seconds warm. Moving a pin six pixels no longer displaced a distant group in any of 32 small-drop trials.
- **Search handles more ways of remembering a note.** Exact titles, incomplete words, long-document text, identifiers and clickable references complement semantic similarity. The frozen neural search benchmark improved from .698 to .810 nDCG@5. Literal matches account for most of the gain. Translation and answer intent remain weak.
- **Local scope.** Work is committed on `improvement/overnight-lattice` from clean main `e02461b`. No merge, push, install, release or changes to your notebook. QA used disposable files, profiles and separate native app identifiers.

[Before and after, six original pairs and nineteen additional views](GALLERY.md) · [Run and recovery guide](../../README.md) · [Engine design](../SEMANTIC_ENGINE.md)

## Open the improved app

Quit other Lattice copies first. The local bundle uses the regular app identity and will open your usual notes and preferences. For a first try, make a new Space from the upper left. Back up the whole notebook tree, including each layout, before switching versions. On first open Lattice can fill in missing capture order and journal fingerprints in `lattice-layout.json`. It may rebuild older semantic caches, so the first map can take longer.

```sh
cd /Users/kai/Documents/Lattice
open "src-tauri/target/overnight/release/bundle/macos/Lattice Overnight.app"
```

The [source instructions](../../README.md#build-from-source-on-macos) build the ordinary Lattice.app. To recreate the separately named bundle from this checkout, see [Git handoff](#git-handoff). The six ignored model files are already present on this Mac. A fresh checkout needs the optional verified download to get MiniLM. With those files absent the app uses local-hybrid-v2. No credentials, paid service or upload are involved.

## Ten things to try

1. Create a throwaway Space. Press **⌘N**, enter a multiline note, press **⌘S** and keep writing. **⇧Return** saves and returns to the map.
2. Write `- [ ]` followed by a task. Return continues a list. Return on an empty item ends it. Toggle a checkbox in Preview, then try **⌘Z** and **⇧⌘Z**. Saved notes update automatically. Changes in a draft wait for Save.
3. Make a note titled **Markov chains**. In another note type `See [[Mar`, accept with Tab, press **⌘S**, then switch to Preview with **⌘E**. Follow the link, inspect backlinks and go back with **⌘[**.
4. Find a phrase that spans bold text with **⌘F** in Preview. Press Return to cycle. Escape closes Find. **⌘E** takes you to the corresponding source.
5. With a pending edit, press **⌘K** and choose **Save and search**. Escape from search should bring you back to the saved editor and caret.
6. Save `Train receipt GR-7721`. Press **⌘F** on the map and search for `GR-772` without quotes. Look for **No exact match**. Search for `GR-7721`, press Return and choose **Results**.
7. Use the arrows to enter the map, then **[** and **]** to cycle. At overview scale, hover or focus a small card to read it. **⌘0** fits the view.
8. Drag two related notes into place. Nudge a pin, try **Auto place** and choose **Undo** while it is visible. With a card focused, **P** toggles its pin.
9. Zoom into one neighborhood, write a note and use **Show** if it lands outside your view. Switch Spaces and return. Check the remembered view and each Space’s spacing settings.
10. Archive a disposable note and restore it from **⋯ → Archived notes**. Wait for **Note restored**. Then quit normally with an unfinished draft, reopen Lattice and review the text before saving.

## What changed and why

### Files, concurrency and recovery

| Starting weakness | Behavior on the branch |
| --- | --- |
| Blind writes could replace a changed note, a missing file or damaged metadata. | Ordered per-Space writes, native directory locks, folder identity, prior contents, filename and archive checks precede replacement. Temporary files are staged privately. A conflict keeps the editor usable. A corrupt layout can disable layout changes while documents remain readable. |
| Replacing a file could alter access or discard Mac metadata. | Preserve permissions and supported Finder metadata, check inherited ACLs, reject unsafe hard links, ownership conflicts and resource forks. Handle lock contention before staging. |
| Drafts disappeared on reload, and ordinary Quit could bypass a failed backup. | Device-local recovery snapshots, ownership, readback, multiple-draft review and a common window/Quit safeguard. If the draft quota fills during an Undo, the editor keeps the text open and can block normal Quit. A changed folder at the same path requires separate-copy review. Retry retains the chosen copy destination. |
| A journal insertion or missing numbered override could send an edit to the wrong thought. | Fingerprint original rows, reserve numbered IDs, preserve CRLF, mixed endings and BOM, and show covered text under **Original scratchpad lines**. After a failed reservation, retry can recheck storage without marking an untouched row unavailable. Unverified older drafts open separately. A new draft copies an original without changing the journal. |
| Stale chooser replies, missing Spaces and concurrent tabs could lose context or data. | Check folder identity at creation, isolate pending operations, expose unavailable folders and retry, refresh the picker, coordinate browser writes with Web Locks or an IndexedDB transaction and verify storage. |
| A destructive action could leave hidden files after interruption. | Archive and Undo preserve Markdown. Mac erase stages recognized files for Trash and reports recoverable interruptions. Unrelated files, other Spaces and unsaved drafts stay outside the operation. |

The [Space session](../../src/spaceSession.ts) owns authored state and ordered writes. [Native persistence](../../src-tauri/src/persistence.rs) checks the filesystem. [Draft recovery](../../src/drafts.ts) and the [derived index](../../src/useSpaceIndex.ts) have separate lifecycles. A slow or corrupt cache can be rebuilt without changing Markdown or manual pins. Recoverable drafts are unencrypted local data. A backup is still necessary. An external editor that ignores the directory lock can race the final check and replacement. No filesystem can make several independent file replacements one atomic transaction through this interface.

### Daily use

- **Writing.** Open an existing card in Preview. Switch to source without losing the draft, scroll context or native Undo. Save while continuing to type. Format selections with ⌘B and ⌘I, including inside Chinese, Japanese and Korean words. Undo and redo Preview checks while a previous save is pending. Continue real list items without rewriting examples inside code. Preserve emoji, Unicode and original line separators. **Open saved note** returns to a capture during a long initial index. Guard submission, dismissal, shortcuts and link completion while composing.
- **Reading.** Follow links and backlinks, return to results, navigate backward and forward, find visible phrases across markup and edit near the match. Editing a visible link label or image description targets that source even if a hidden URL contains the same text. Markdown tables, nested tasks and partial checklist progress are covered. Remote images stay blocked. External destinations require confirmation. Extremely deep Markdown can open as editable plain text.
- **Links.** A chosen suggestion stores the destination ID and a readable alias. For an original scratchpad row the link also carries its fingerprint. Ambiguity, archived notes, missing revisions and moved rows cannot silently redirect an accepted choice. Handwritten titles retain their existing behavior. Use exact filename case for a handwritten ID. Generated aliases can use fullwidth equivalents for delimiters and operators that would break the surrounding Markdown. Ranked unquoted Space search folds these forms together. Quoted search and editor Find preserve the distinction.
- **Finding notes.** Browse recent notes, rerank while retaining the selection, search literal text during indexing, distinguish missing identifiers from suggestions and highlight matching passages. Escape restores focus and camera. Quoted search retains substring behavior. Large result lists render a window around the selection.
- **Canvas.** Focus the map once and use the keyboard to reach any visible card. Hover or focus for a readable overview. Pan and zoom under the pointer. Fit, restore the last manual view, bring an empty view back to the cards or reveal an offscreen capture. Filters no longer rearrange the underlying Space.
- **Layout.** Measured card sizes drive a single settlement. A floating note chooses one strongest eligible pin at full precision. Pin changes reconsider followers across the Space. Preserve a settled group translation when safe, and solve collisions when a move makes that necessary. Accept a final position before animating. Respect Reduce Motion, handle interruptions and restore the map and settings together on Undo.
- **Engineering.** Split camera, relationships, placement and index work into focused modules. Cache features and reuse unchanged scores. Bound candidate storage, interrupt obsolete work, defer large layouts to a worker and stop hidden decorative animation. Keep cards mounted for keyboard access. Reading, ranking, graph and layout code share one resolver. Unchanged Markdown contributes its cached target names while destinations are resolved afresh.

## Retrieval and graph quality

We froze two synthetic 64-note Spaces at `6894a67`, each with 36 queries and 49 graded pairs. English, Korean and Traditional Chinese notes cover courses, research, work, tasks and personal life. The fixtures include ambiguous terms, paraphrases, negation, long notes, duplicates, names, explicit links and different languages. The development split informed the ranking choice. Baseline aggregates by intent were visible during development. One author supplied both collections in the same intent order. The held-out check was only partly blind. The original `e02461b` and frozen `eddd082` candidate each ran on held-out data with three repetitions for timing. The following numbers describe those search APIs. Later changes have their own checks below.

| Held-out measure | Quantized MiniLM | Local fallback v1 → v2 |
| --- | ---: | ---: |
| Precision at five | .233 → .250 | .150 → .217 |
| Recall at five | .690 → .773 | .472 → .718 |
| nDCG at five, higher ranks count more | .698 → .810 | .465 → .746 |
| Mean reciprocal rank | .733 → .854 | .530 → .810 |
| Intended direct edges, of 21 | 14 → 14 | 8 → 8 |
| Unwanted direct edges, of 28 | 13 → 4 | 4 → 2 |
| Judged pair accuracy | .592 → .776 | .653 → .694 |

**What worked.** Keep the bundled q8 MiniLM, normalize Unicode, deduplicate exact inputs and infer one distinct note at a time. This avoids padding a short note to a long neighbor’s token length. Enforce one model revision per index. During rebuild or after a worker error, keep literal retrieval available. Blend cosine with exact phrase priority, term coverage and a length-adjusted BM25 contribution over the whole document. A reciprocal-rank alternative hurt paraphrases on development. Correct a sign error and non-Latin token handling in the deterministic fallback.

**How far this evidence goes.** On the neural run, 42 → 45 relevant results occupied 180 top-five slots with only 57 labeled positives available. Ten exact searches and one tail query contributed about three quarters of the nDCG gain. Mean nDCG@5 across nine paraphrases stayed at .932. All four translation probes missed the first five in both engines. Just 49 of 2,016 possible pairs were judged. A good result here cannot establish everyday satisfaction or general semantic understanding. [Protocol, raw results and candidate comparisons](../../benchmarks/semantic/RESULTS.md)

### Separate checks on later changes

| Question and source | Observed result |
| --- | --- |
| [Does a unique first line beat a mention?](../../benchmarks/navigation/README.md) | First on 11 → 15 of 15 title requests for MiniLM, 8 → 15 for fallback. Across all 30 validation queries, 24 → 28 and 18 → 25. |
| [Can you stop typing mid-word?](../../benchmarks/navigation/prefixes/README.md) | On a new 43-note Space, first on 15 → 17 of 17 interrupted titles for MiniLM and 12 → 17 for fallback. Across 34 queries, 28 → 30 and 23 → 28. No reported losses on that set. |
| [Do links and equivalent Hangul spellings agree?](../../benchmarks/canonical/blind/README.md) | Fourteen search Spaces, first acceptable result on 21 → 32 of 32 queries for MiniLM and 23 → 32 for fallback. Four other Spaces, 15 → 23 and 18 → 23 correct Korean direct-edge decisions out of 23. |
| [Does an internal ID distort the text?](../../benchmarks/aliases/README.md) | At `aeebe73`, first of 32 queries with title, raw ID and readable ID alias respectively was 25, 21, 28 for MiniLM and 16, 15, 16 for fallback. All 26 chosen links resolved. From raw ID to alias, nine neural query ranks improved and none fell. Seven fallback ranks improved, eight fell and 17 stayed the same. |
| [Are everyday inferred relationships useful?](../../benchmarks/context/README.md) | In a new 84-note notebook, useful pairs 51 → 54 of 74 and distracting pairs 81 → 35 for MiniLM. Fallback lost four useful pairs, 46 → 42, and reduced distracting ones from 85 to 54. Unlabeled pairs count as distracting in this study. |
| [Do direct answers rank above reminders?](../../benchmarks/semantic/answers/README.md) | On 16 targeted questions, MiniLM put the answer first 6 times with the blend versus 7 with pure cosine. All 16 were in the first five with the blend. This remains an open ranking problem. |

The neural model receives a single representation of a document. Its input stops at 2,048 UTF-16 code units before any further tokenizer limit. Two long documents with the same introduction can have identical vectors. The lexical pass can still find a phrase at the end.

The spelling, alias and direct-answer studies were focused diagnostics. Their fixture checksums were committed with results. The direct-answer script scores recorded rankings and cannot rerun inference on its own. The separate title navigation study committed both sets of judgments in advance.

We left automatic lists of inferred neighbors out of Preview. On a 50-note development notebook, the reference change moved the number of useful neural suggestions from 28 of 66 to 30 of 62. Explicit links and backlinks give the reader a clearer reason to navigate. The map still uses learned relationships.

## Performance and spatial measurements

Medians on the same M5 Pro with generated data. Numbers with different harnesses have different start and end events. Hardware paint, cold OS caches and battery draw were never measured. The [performance report](../../benchmarks/performance/README.md) includes raw trials, revisions and reproduction commands.

| Test | Before | After |
| --- | ---: | ---: |
| Native 100 notes, fresh / warm, five launches per condition | 2,929 / 979 ms | 1,836 / 440 ms |
| [Native 500 notes](../../benchmarks/performance/README.md#final-code-on-the-mac), fresh / warm, five launches per condition | 14,109 / 3,463 ms | 6,086 / 689 ms |
| Native 500 notes, capture enabled, fresh / warm | 384 / 418 ms | 379 / 395 ms |
| [Production Chromium 250 notes](../../benchmarks/performance/README.md#final-code-in-chromium), fresh / warm card elements | 5,549 / 853 ms | 2,525 / 63 ms |
| Chromium 250 notes, typing to first search options | 280 ms | 153 ms |
| Chromium 250 notes, save to card / editor closes | 523 / 18 ms | 11 / 14 ms |
| MiniLM engine, held-out 64 notes, initial index / warm restore | 12,705 / 46 ms | 2,176 / 13 ms |
| Same engine, edit / rebuild | 53 / 11,139 ms | 21 / 759 ms |
| Same engine, query p50 / p95 | 4.1 / 6.9 ms | 4.5 / 8.1 ms |
| Same engine, sampled peak renderer RSS | 1,506 MB | 643 MB |

Native startup spans entry to Rust main through the second animation callback after all cards are visible and the map is ready. Each launch uses a new process. Every warm launch reused all vectors. The baseline is `e02461b`, and candidates are `74c0677` at 100 notes and final code `932d618` at 500. Including an [earlier 500-note comparison](../../benchmarks/performance/README.md#larger-mac-space), the native probe ran 52 launches. The browser comparison uses `932d618`, five runs and a DOM observer. All baseline browser trials preceded the candidate trials. The editor can still cover a newly mounted card while storage confirms the save. The 64-note engine trials include a deliberately long outlier, worker startup and headless settlement. They exclude notebook file I/O and the interface. Each query percentile pools 108 timed calls per revision and backend.

### Geometry, motion and scale

- [Pure simulation](../../benchmarks/spatial/README.md) cut median step time at 1,000 cards from 10.99 to 0.66 ms and at 5,000 from 259.42 to 5.29 ms. The 100-follower and duplicate fixtures went from 199 and 225 overlapping pairs in animated mode to zero. Manual pins stayed fixed. The nearest center belonged to a linked note less often at 500 and 1,000 cards, 455 → 441 and 899 → 887.
- [Fitting nine cards](../../benchmarks/spatial/README.md#fit-of-the-nine-note-space) improved zoom from .451 to .851. Repeated filtering moved unrelated notes by up to 61.89 world units before and zero after. In 4,860 synthetic two-blocker cases per mode, 800 instant and 1,430 stepwise stalls fell to zero.
- [Pin movement](../../benchmarks/spatial/pin-motion/README.md) at six pixels left the distant group exactly still in 32 of 32 tests. Prior displacement reached 151.85 screen pixels. Larger drops can require a wider solve. All 40 cases survived reload, and 20 of 20 pairs agreed across motion preferences.
- [Undo through reload](../../benchmarks/spatial/README.md#undo-while-zoomed-into-a-floating-card) restored positions, camera, spacing and signature in 4 → 24 of 24 cases. Blank views fell from 16 to zero. Keyboard pinning settled in 419 and 556 ms for 40 and 180 notes, down from about 18 seconds. Cards can intersect more during the short transition.
- At 5,000 notes, using identical precomputed vectors, a cold graph took 8.46 → 2.80 seconds with MiniLM and 5.61 → 1.34 seconds with fallback. On fallback maps, moving a held card through 30 steps took 6,231 → 658 ms with a p95 frame gap of 83.4 → 16.8 ms. With 1,500 or more notes, only the held card follows the pointer until release.
- A 5,000-card fallback comparison from intermediate `ecc6456` to `74c0677` cut map startup from 8.60 to 5.42 seconds, longest startup task from 2,307 to 278 ms and save to visible cards from 1,035 to 223 ms. The control with workers disabled also took 5.43 seconds. These results include several changes. At 500 and 1,000 cards, derived cache commits took longer.

### What still costs time

- **First index.** On 5,000 short notes, [production Chromium with MiniLM](../../benchmarks/performance/README.md#large-spaces-with-the-actual-model) took roughly 48.45 seconds to show the full map on both intermediate builds, `3c00fcf` and `cc035f7`. Capture was available in about 149 ms. During that wait you can search the text, write and revisit the latest save. A thousand longer, linked notes took about 66 seconds.
- **Panning.** On the same 5,000-note trial, renderer work over 45 pointer movements fell from 2,921 to 1,133 ms. The 95th percentile gap between animation callbacks fell from 66.7 to 16.8 ms. With the fallback engine the gesture took 3,276 → 1,540 ms. Below one CSS pixel per em, the overview paints tinted card shapes and hides the text. The buttons, accessible names and readable focus previews remain. At 1,000 notes the effect was negligible.
- **Variable memory.** Warm 5,000-note neural startup improved from 6.31 to 4.43 seconds in the median. Sampled Chromium JS heap rose from 47.6 to 111.9 MiB. One of the three later trials took 6.26 seconds with 47.7 MiB. Garbage collection was uncontrolled. This sample says little about the working set of the Mac app. At 1,000 notes warm startup slowed from 295 to 324 ms. At 5,000 notes editor focus slowed from 48 to 60 ms.
- **Editing connected notes.** [A separate comparison](../../benchmarks/performance/README.md#rebuilding-links-after-an-edit) measured parsing and link indexing for one changed file among 1,000 longer documents at 226.91 → 4.27 ms in Node. With the actual neural worker in Chromium, median save to editor close fell from 250.0 to 54.8 ms, save to new card from 234.7 to 41.8 ms. Search stayed near 168 ms. The browser trials used `1926c13` and `177f279`, three runs each, control first. Other development work was running during that comparison.
- **Smaller Spaces.** In the final comparison at 250 cards, capture enablement slowed from 58 to 61 ms and pan renderer work increased from 129 to 132 ms. Idle renderer work fell from 25 to 14 ms/s. At ten notes, the editor took 2.8 → 19.1 ms to close. At 250, closure ranged from 13.7 to 30.6 ms. The earlier candidate showed a slowdown at this size too, so the final median improvement in closure may be noise. Small differences can reflect background load. Waiting for confirmation protects unsaved text even when the new card is ready sooner.

## What was verified

The [starting point](BASELINE.md) passed 31 Node and two Rust tests. The original app still allowed stale saves, lost drafts on reload and mixed embedding backends. The final production source is `932d618`. Final checks ran on Node 25.9.0, Chromium 153.0.8010.12 and Cargo 1.100.1. All counts below refer to separate suites.

| Check | Result | What it covered |
| --- | --- | --- |
| `npm test` | 275 passed | Storage, recovery and sessions, Markdown, links, query ranking, cache integrity, cancellation, geometry and navigation |
| `npm run test:browser` | 230 passed | Real interactions and injected faults in disposable Chromium profiles. Includes tab races, IndexedDB and quota failures, selection, task history, IME event sequences, focus, resizing, motion and drag interruption |
| `cargo test --locked --offline` in `src-tauri` | 36 passed | Temporary directories, racing native operations, revision conflicts, folder replacement, locks, metadata, scratchpads, archive, mock Trash and interruption recovery |
| `node --test benchmarks/semantic/metrics.test.mjs` | 3 passed | Disjoint fixtures, graded retrieval arithmetic, labeled graph pairs and isolated notes |
| TypeScript, Vite, Rust and Tauri | Passed | `npm run build`, `npm run check:offline`, `cargo check --locked --offline`, `cargo fmt --check` and release-mode app packaging. Vite still warns about Lucide module directives. Clippy was unavailable. |
| Final spatial repeat | Passed | 24 Undo scenarios, 40 pin movements, 9,720 blocker cases and the simulation matrix. Undo and motion JSON matched the recorded results exactly. |
| Clean Git archive | Passed | Offline lockfile install, Node and metric tests, app and site builds. With no weights, search and reading used the fallback and the asset check failed as intended. With all six verified files restored, the asset check and MiniLM passed. Both runs observed zero external requests and zero browser errors. |

The site build was a local compile check. The ordinary Vite development page also loaded MiniLM without the startup error overlay. The [gallery](GALLERY.md) compares original and changed views at matching sizes with synthetic material. It includes the minimum 850 × 560 window, keyboard focus, reading, recovery and the 5,000-note overview.

### Native interactions and independent review

- Ran release-mode Mac copies with separate identifiers and disposable notebooks. Checked creation and saving, Markdown formatting, tasks, links, backlinks, returning to a search, restoring a missing Space, moving pins, Undo, recovery and Quit. Deliberately blocked storage in a test profile and verified Quit protection. Re-tested cases where an earlier change looked correct in Chromium but failed in WebKit.
- On a Mac with a synthetic journal, quit with an unfinished edit, shifted the rows and verified recovery to a separate UUID file. An unchanged row then recovered in place to its own numbered file. Verified the journal and twelve other originals. In another profile, checked repeated task reversal, link completion, backlinks and Back. All eleven starting files kept their hashes.
- On the last code revision, applied italics to 서울 beside an emoji, switched between Markdown and Preview and reversed the formatting. An insertion point inside the bold marker protected that marker. Dismissal restored the correct card. Both original files kept their SHA-256 hashes.
- Six initial investigations ran in waves with three concurrent agent slots. Separate engineering, product, semantic and reliability reviewers challenged the integrated work. Their findings included a draft race during failed saves, folder replacement, journal mismatches, delayed Space changes, links resolving to the wrong source, regressions in Preview Undo and misleading benchmark interpretations. The [checkpoints](PROGRESS.md) and [experiments](EXPERIMENTS.md) record the fixes, rejected approaches and repetitions.

A continuous Chromium walkthrough ran at 850 × 560 with reduced motion and 1240 × 800 with ordinary motion, each with the default engine and with workers disabled. Each session created a Space, saved seven notes, followed a link, edited the second of two matches across bold markup, returned from search, moved pins, switched Spaces, archived and restored a card and recovered a draft after reload. No unhandled page errors or nonlocal requests occurred in the four completed runs. In a separate interruption test, forcing reload through the browser unload guard during **Saving changes…** left a newly restored card archived. Its text remained intact. Waiting for **Note restored** committed the change. Ordinary Mac Quit waits for pending writes.

The ordinary-profile application was built separately and left unopened. Its executable is arm64, bundle ID `local.spatialnotes.lattice`, version 0.1.0. A linker signature alone failed strict verification, so the new local bundle was signed ad hoc and passed `codesign --verify --deep --strict` and property-list validation. It has no Developer ID or notarization. Tauri reported 42.20 → 32.70 MiB after packaging only the required runtime files. The main JavaScript chunk grew from 484.06 to 626.03 kB. The embedding worker is 548.44 kB and the separate layout worker is 17.44 kB.

## Decisions worth reviewing

1. **Preview first.** Existing notes open for reading. ⌘E switches to Markdown. Spelling and punctuation replacements are off in source to keep typed syntax intact. Check that this fits your everyday writing.
2. **Explicit navigation.** The editor inserts stable IDs and readable aliases. The source is more verbose. Suggested neighbors stay off the reading surface because the graph study still produced many weak suggestions.
3. **Recovery and privacy.** Drafts stay in unencrypted local app storage. If text, row or folder identity is uncertain, recovery favors an extra copy. There is no cloud sync. Keep an independent backup of the whole notebook.
4. **Spatial memory.** Simple drags preserve a settled group. Large or obstructed drops can move neighbors. The very distant overview trades unreadable glyphs for tint and focus previews. Tiny pinned cards open from the center. Two deliberately overlapping pins can still cover one another. A pin is authoritative unless you explicitly move it, release it, use Auto place or adjust pinned spacing.
5. **Model and scope.** Keep the same local English-oriented model, an offline fallback and full-document lexical retrieval. The evidence did not justify a larger multilingual download, chunk index, approximate search, a new editor or a separate command palette.

## Remaining exposure and next cycle

No unresolved new loss of authored Markdown was reproduced in the final checks. A backup and further field testing remain important.

1. **Before a wider beta**, cover physical Chinese, Japanese and Korean input systems, VoiceOver, high-refresh trackpads, Dock and system termination, real Trash restore, external link handoff and installation on another Mac. Use disposable accounts. Recheck the supported macOS versions and prepare Developer ID signing and notarization separately.
2. **Harden recovery**, especially full disks, power interruption, Force Quit, changing sync folders and independent editors on network volumes. Neither identical journal rows nor changes before the first recorded fingerprint can always be disambiguated. An interrupted first edit may reserve a numbered filename before its file exists. Use **Review originals** and the [recovery guide](../../README.md#your-files-and-recovery). Decide whether drafts need a separate protected store.
3. **Profile the Mac at 5,000+ notes.** Measure actual WKWebView working set, frame presentation, battery and long sessions. Cold graph costs still grow quadratically. Investigate incremental candidates, long-input scheduling and heap retention with exact-ranking and position controls. Preserve keyboard access if cards are culled.
4. **Re-evaluate search** with independently labeled, genuinely blind collections, including translated queries, intent, weak links, negatives, ambiguous titles and code formats beyond the current identifier heuristic. Compare optional multilingual models and chunk retrieval only if recall gains warrant the local cost.
5. **Simplify the largest remaining components.** Separate more of the editor and map interaction state from `Paper`, `SpaceMap` and `main` behind the new integration tests. Keep the file format and recovery behavior stable.

## Git handoff

The original tree was clean at `e02461bc57afafb24dcff47b2388347512785b87`. The branch is `improvement/overnight-lattice`. Main still points at the starting commit. The app was built from `932d618a81a8d4b832fede620fd6e2416209fd8d`. These are selected checkpoints. Commits after the app build add evidence, a regression test, and documentation only.

| Area | Checkpoints |
| --- | --- |
| Baseline and fixtures | `7c55a39`, `6894a67` |
| Native writes, Space sessions and Quit | `8542c8c`, `50855cd`, `525f75b` |
| Embedding consistency, retrieval and graph | `f6e8a10`, `05ec85c`, `eddd082`, `090b13a` |
| Collision handling, layout worker, motion, settled groups and overview | `073c142`, `da0b971`, `0ac2480`, `d636f90`, `20bf333` |
| Editing, reading, stable links and indexed lookup | `fc0f16a`, `ff872f5`, `20713eb`, `177f279` |
| Browser coordination, journal recovery and reservations | `91502a5`, `b57a091`, `1926c13` |
| Capture feedback, source ranges, Preview history and formatting | `11ba758`, `7bb7bb5`, `8144681`, `932d618` |
| Final paired measurements and restore protection test | `ae2ec06`, `e1088de` |

For the full history run `git log --oneline e02461b..improvement/overnight-lattice`. The local bundle is an ignored build product and can be rebuilt from this checkout. No remote changes, deployment or installation took place.

To reproduce the separate local bundle on this Mac, quit Lattice, use the verified model assets and run from the repository root. This command targets the generated Overnight copy only. Cargo's offline option assumes the dependencies are already cached.

```sh
CARGO_NET_OFFLINE=true CARGO_TARGET_DIR="$PWD/src-tauri/target/overnight" \
  npm run tauri -- build --bundles app --config '{"productName":"Lattice Overnight"}'
npm run check:offline
app="$PWD/src-tauri/target/overnight/release/bundle/macos/Lattice Overnight.app"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
```

The [offline review renderer](review/render.mjs) embeds the 31 screenshots with the report. To recreate the viewer from the repository root after `npm ci`, run the following commands. Local links to code and raw measurements use paths relative to the generated file.

```sh
node docs/overnight/review/render.mjs
open "src-tauri/target/overnight/Lattice Review.html"
```
