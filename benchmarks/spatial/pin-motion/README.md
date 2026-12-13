# Moving one pin without rearranging distant cards

In five synthetic Spaces of 21 to 315 cards, dragging West orchard six pixels moved an East gate card by as much as 151.848 screen pixels on the baseline. After the change, every East link stayed still and each West link moved exactly with its pin in all 32 six-pixel drops, including the detour, hidden-task and spacing cases.

The [baseline](before.json) used `8a846e8` and the [candidate](after.json) used `d636f90`. Both ran on Apple Silicon under macOS with Node 25.9.0 and Chromium 153.0.8010.12.

| Release check | Before | After |
| --- | ---: | ---: |
| Identical positions with and without Reduce Motion | 0/20 | 20/20 |
| East stayed still and West moved by the pin delta | 0/40 | 34/40 |
| Exact coordinates and settlement signature after reload | 40/40 | 40/40 |
| Overlapping pairs after release | 0 | 0 |
| Rendered positions differing from storage | 0 | 0 |
| Linked notes closer to the opposite East/West pin | 0 | 0 |

The larger diagonal and contact gestures can still move distant cards. When the group could interact with another card or a follower could cross the midpoint toward another pin, the regular solver takes over. The measurements concern settled destinations. Cards can cross during a drag or animation.

## Reproduce

Build both checkouts with the same dependencies, local MiniLM weights and fonts. From this directory, run the [runner](pin-motion.mjs) against each production bundle. Set `CHROMIUM_PATH` if Playwright needs a specific headless Chromium executable.

```sh
node pin-motion.mjs /absolute/path/to/baseline/dist > /tmp/pin-before.json
node pin-motion.mjs /absolute/path/to/candidate/dist > /tmp/pin-after.json
```

Each run uses 40 fresh browser contexts on a loopback Vite preview and blocks external requests. Ten fixed synthetic Spaces run with local MiniLM and with workers disabled for the fallback, each with both motion preferences. The script checks the engine and the starting geometry. The viewport is 850 × 560. A fixed Playwright clock advances 208 ms at the drop point. The detour also holds near East gate for 304 ms. Tasks hidden for a drag reappear before comparison.

Each JSON row combines four drops. `matchingPairs` counts exact agreement across motion preferences within each engine. `maxEastPx` measures the largest movement among East links. `maxWestErrorPx` measures the largest distance from where a West card would land if it moved exactly with the pin. Both use the pre-drag screen scale. `exactDrops` counts drops with both errors below 0.001 pixels. `wrongSide` compares the two named pin centers for explicit links.

## Score gap control

Run `node score-gap.mjs /absolute/path/to/dist` on each build. The [control](score-gap.mjs) supplies synthetic unit vectors to the browser’s embedding worker interface. West and East occupy distinct coordinate axes. Every follower starts with 0.6 on each axis. Even-numbered followers get an extra `1e-12` on West, odd-numbered followers get it on East, and a unique spare coordinate completes each unit vector. The two cosines round to the same visible value.

Both builds passed all six cases with 8, 30 and 132 followers under both motion preferences. Initially all followers grouped around West. Pinning East split them by the tiny score gap, a six-pixel move kept the split, reload preserved every coordinate and releasing East returned all followers to West. This control tests routing with known vectors. It makes no claim about model quality.
