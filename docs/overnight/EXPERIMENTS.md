# Experiments

Baseline and candidate runs must share datasets, browser settings and hardware. Separate pure engine tests, actual bundled model inference, browser timings and packaged WKWebView checks. Keep development and held-out relevance judgments separate. No private notes.

- Retrieval tuning uses a frozen, disjoint synthetic split. Development nDCG@5 moved from .744 to .856 with a preliminary lexical + neural blend. The fallback is run separately. These development results are for selection only. See benchmarks/semantic for the fixed judgments, final results and methodology.
- A single long input in a padded inference batch inflated memory use and made later per-note embeddings sensitive to the rest of the batch. Comparing single-input and grouped jobs favored single inputs with cancellation points.
- A frozen nine-card screenshot and a browser filter test exposed cramped camera fitting and movement after clearing filters. See benchmarks/spatial for solver and interaction measurements, residual limits and nearest-linked counts.
- Current Chromium tests cover browser storage conflicts, malformed documents, recovery failures, task editing, link confirmation and isolated Spaces. A separate WKWebView bundle with a temporary absolute folder verified recovery after a real window close. Clipboard paste, simulated composition and a real CJK input method are distinct checks. Real IME candidates still need manual testing.
