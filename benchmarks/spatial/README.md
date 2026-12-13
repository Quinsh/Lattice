# Spatial benchmark

Run `node benchmarks/spatial/run.mjs [checkout-root] [run-count]` with the same Node version for both checkouts. The optional root selects the physics implementation. The default run count is three. The benchmark uses deterministic synthetic inputs, warms the solver and emits JSON Lines to stdout.

- **stepMs** is the median CPU time of the first 18 animated ticks of the mixed-size neighborhood fixture (five ticks at 5,000). It excludes display rendering, React, embedding and graph computation.
- **settleMs** is median elapsed time for the full simulation including seeding for isolated cards. **ticks** counts solver ticks. Reaching the tick cap does not imply physical convergence.
- **overlaps** and **area** cover intersecting card pairs and their summed intersection area in square plane units. The area can double-count shared portions. **movedPins** counts manual pins displaced without Auto place.
- **nearestLinked** counts cards whose nearest center belongs to a directly linked card. It is a geometry diagnostic. It is especially uninformative for isolated cards and duplicate text, where there is no unique intended nearest neighbor.

Neighborhoods contain groups of five with occasional fixed pins. Isolated cards start without coordinates. Followers crowd one fixed pin. Duplicates use three fully shared nearest neighbors to mimic ties under a nomination cap.

## December 2026 comparison

Apple M5 Pro, Node 25.9.0, synthetic fixtures above. Compare `e02461b` with the spatial solver in this branch. No runtime thresholds are enforced in CI.

| Measure | Baseline | Candidate |
|---|---:|---:|
| Animated step, 100 / 500 / 1,000 / 5,000 cards (ms) | 0.169 / 3.509 / 10.993 / 259.419 | 0.067 / 0.389 / 0.664 / 5.294 |
| Instant neighborhoods, 100 / 500 / 1,000 cards (ms) | 36.427 / 546.931 / 2354.012 | 10.163 / 76.263 / 175.234 |
| Isolated cards, 100 / 500 / 1,000 cards (ms) | 36.762 / 733.672 / 2819.001 | 6.500 / 57.023 / 137.635 |
| Intersecting pairs, 100 followers, animated / instant | 199 / 8 | 0 / 0 |
| Intersecting pairs, 100 duplicates, animated / instant | 225 / 18 | 0 / 0 |
| Nearest linked centers, neighborhoods, 100 / 500 / 1,000 cards | 100 / 455 / 899 | 100 / 441 / 887 |

All runs preserved the manual pins. The spatial index changes pair traversal order for large collections. Some layouts differ, and nearest-linked counts fell modestly at 500 and 1,000 cards. Large dense cases still hit the tick cap. The final projection resolves residual collisions and leaves deliberately overlapping fixed pins alone. These measurements do not establish interactive frame rates or real-user satisfaction.

## Browser checks

Build the app, run `npx vite preview --host 127.0.0.1`, and pass its port to `node benchmarks/spatial/scenarios.mjs 4173`. The script uses a fresh headless Playwright context. Set `CHROMIUM_PATH` if the Playwright default browser is unavailable. It blocks nonlocal network requests and only populates synthetic browser storage.

The script checks fit, pair intersections, warm reloads, drag cancellation, keyboard pinning, pin-dot release, interrupted spacing changes and malformed-layout protection. With two regular pins and one task pin, it hides tasks, previews the hidden pin in search, edits a visible note to link to it, runs Auto place and reloads. The test compares card coordinates independently of camera movement. Filtering must leave those coordinates unchanged, and Auto place may only change visible pins.

In a separate nine-card reproduction on `f3579f7`, a note linked to a task pin. Hiding and restoring tasks three times moved all eight other cards by up to 61.89 plane units. After the fix the maximum displacement was zero. Restoring the task after editing the linked note also produced zero displacement, down from 36.33 units.

## A follower trapped behind two pins

Run `node benchmarks/spatial/obstacles.mjs [checkout-root]` with a checkout of `4d1f8fb` and again on this branch. Two blockers have varied width, height and separation. A third fixed pin wins by a score difference of .000001. The 4,860 fixtures in each solver mode also vary the winning pin’s distance, starting height and the moving card’s dimensions.

| Cases | Before | With final clearance check |
| --- | ---: | ---: |
| More than twice preferred distance, instant | 800 | 0 |
| More than twice preferred distance, stepwise | 1,430 | 0 |
| Still behind the blockers, instant / stepwise | 785 / 1,425 | 0 / 0 |
| Moved pins or intersecting pairs | 0 | 0 |

The two-distance cutoff identifies stalls in this fixture. It is not a general measure of layout quality. A crowded ring without an open slot can still leave a card farther away. The [gesture test](../../tests/browser/gestures.test.mjs) releases a real card and checks its destination across reload. The [gravity tests](../../tests/gravity.test.ts) also cover an occupied ring, simultaneous retries, Auto place, deliberate speed limits and a moving pair elsewhere.

## Undo while zoomed into a floating card

Run `node benchmarks/spatial/undo.mjs /absolute/path/to/dist` on the production builds of ca3d0a3 and cb357ac with local weights. The test uses an isolated Chromium context for each of six gestures, both motion preferences and both local engines. It checks the rendered map against the saved positions, zooms in on an East gate bus note, then tries Auto place, a slider step, coalesced adjustments, Reset, filtered Auto place and cancellation. The three pins and ten floating cards are synthetic.

| After Undo and reload | [Before](undo-before.json) | [After](undo-after.json) |
| --- | ---: | ---: |
| Exact positions, layout signature, camera and spacing in both checks | 4/24 | 24/24 |
| Blank view immediately after Undo | 16/24 | 0/24 |
| Maximum floating drift immediately after Undo, world units | 268.408 | 0 |

The four baseline passes were cancellations. This comparison covers one arrangement at 850 × 560. Undo should yield to deliberate subsequent edits. A separate 12-case check added a pin, moved one, changed a link, captured a note, changed spacing or hid a category after placement. Each action survived reload. A separate four-case archive test restored the original geometry and camera through Undo and reload.

See the [paired pin drag study](pin-motion/README.md) for destination stability across both engines, detours, filtering, Reduce Motion and a controlled score gap of 10⁻¹².

### Fit of the nine-note Space

[Two fresh views](fit.json) at `e02461b` and `d2068a6` used the same model, fixture, viewport and reduced-motion setting. With both production outputs served on loopback, run `node benchmarks/spatial/fit.mjs 4173 4175`, using their actual port numbers. The script checks that the card bounds stay fixed across two samples. Fit zoom was .451409 and .850693 respectively. The occupied width rose from 649 to 1,030 CSS pixels. This measures the combined effect of positions, sizing and camera policy on this single fixture.
