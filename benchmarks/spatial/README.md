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

Build the app, run `npx vite preview --host 127.0.0.1`, and pass its port to `node benchmarks/spatial/scenarios.mjs 4173`. The script uses a fresh headless Playwright context. Set `CHROMIUM_PATH` if the Playwright default browser is unavailable. It blocks nonlocal network requests and only populates synthetic browser storage. It checks fit, pair intersections, warm reload, filter round trips, drag cancellation, persistent manual pins, interrupted and completed Auto place, pin-dot release and malformed-layout protection.
