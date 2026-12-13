# Lattice in use

[Engineering report](FINAL_REPORT.md) · [How to run Lattice](../../README.md)

The first six pairs use the same synthetic notebook on both revisions. The canvas, reader and search use a 1240 × 800 viewport. The menus and close-up views use the minimum 850 × 560 window. The screenshots come from the production web build in isolated Chromium. They exclude macOS window chrome. Open any image at full size to inspect the labels and focus rings.

## Before and after

| e02461b | Overnight branch |
| --- | --- |
| ![Original empty Space](screenshots/before-empty.png) | ![First note and keyboard hints](screenshots/after-empty.png) |
| ![Original nine-note map](screenshots/before-canvas.png) | ![Nine-note map fitted to the available area](screenshots/after-canvas.png) |
| ![Original Preview with literal wikilink brackets](screenshots/before-reader.png) | ![Reader with a link to the Markov chains note](screenshots/after-reader.png) |
| ![Original search for Markov chains](screenshots/before-search.png) | ![Title result and excerpts for Markov chains](screenshots/after-search.png) |
| ![Original workspace options](screenshots/before-options.png) | ![Workspace actions and filters](screenshots/after-options.png) |
| ![Original list of Spaces](screenshots/before-spaces.png) | ![Space picker and creation field](screenshots/after-spaces.png) |

## Writing and navigation

| Link to a note | Find inside a note |
| --- | --- |
| ![Choosing a local note from the text cursor](screenshots/after-link.png) | ![Find with the current match in the note](screenshots/after-find.png) |
| **Search a Space while editing** | **Return to a result** |
| ![Save and search while an edit is pending](screenshots/after-save-search.png) | ![Reading a result in context](screenshots/after-result.png) |
| **Missing identifier** | **Saved beyond the visible map** |
| ![No exact match above suggestions](screenshots/after-no-match.png) | ![Show control for a newly saved note outside the camera](screenshots/after-capture.png) |
| **Keyboard shortcuts** | **Space settings** |
| ![Keyboard guide at the smallest supported size](screenshots/after-shortcuts.png) | ![Controls for layout and settings](screenshots/after-settings.png) |

## A denser map

![Overview with a legible card preview](screenshots/after-overview.png)

## Recovery

| Last Space unavailable | Original scratchpad lines |
| --- | --- |
| ![Retry or select an available Space](screenshots/after-unavailable.png) | ![Original lines available behind numbered documents](screenshots/after-originals.png) |
| **Missing numbered file** | **Save failure** |
| ![Missing revision recovery](screenshots/after-missing.png) | ![Editor keeps the text after a failed write](screenshots/after-save-failure.png) |

The unavailable Space and failed save are controlled desktop bridge simulations. The missing-Space flow was also exercised separately in WKWebView by disconnecting and restoring a synthetic child directory.

## During a first index

![A newly saved note can be opened while the map loads](screenshots/after-cold-save.png)

With worker startup deliberately paused, the editor saved a new note alongside 1,000 existing notes. **Open saved note** returns to the latest capture. **Browse recent notes** also supports text search.

## Editing what you found

| Find in Preview | Edit Markdown |
| --- | --- |
| ![Blue highlighted in the visible wikilink](screenshots/after-visible-hit.png) | ![Only the visible Blue selected, leaving the preceding URL intact](screenshots/after-visible-source.png) |

The earlier URL also contains “Blue”. After Escape and ⌘E, editing changes only the selected label.

## Fitting 5,000 notes

| Intermediate build `3c00fcf` | Integrated build `11ba758` |
| --- | --- |
| ![Subpixel labels in the old overview](screenshots/intermediate-tiny-map.png) | ![The same note positions with muted group tints](screenshots/after-tiny-map.png) |

![Hover reveals a readable full-size preview](screenshots/after-tiny-preview.png)

Both maps use the same repetitive fallback fixture, a 1240 × 800 viewport and Fit. These are stress tests. A personal notebook can settle into a very different shape. See the [gesture measurements](../../benchmarks/performance/README.md#subpixel-text-on-the-overview-map).
