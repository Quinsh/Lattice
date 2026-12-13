# Document alias input experiment

Run `node benchmarks/aliases/run.mjs > /tmp/lattice-aliases.json` from the repository root to reproduce the [recorded ranks and pair diagnostics](results.json). The runner uses local model files, the installed Playwright Chromium or `CHROMIUM_PATH`, a disposable Vite build, an isolated browser and an ephemeral loopback port. It rejects changes to the frozen fixtures, model mismatches, unexpected backend changes and external requests. Output includes each query's rank, every pair of linked sources with an embedding edge and the model fingerprint.

See [the frozen protocol](protocol.md) for labels and metrics. All 62 notes compete for each result. The 16 linked source notes have 32 queries. Four unlinked controls have eight queries. The six runs use the production parser, graph and search. The raw arm removes the parser's `embeddingText` override to reproduce the former input and script guard. The alias arm uses the new field. Both use identical Markdown and lexical data. The title arm rewrites the synthetic links as `[[Title]]`, so its lexical inputs differ. Only the raw and alias arms isolate the ID treatment.

## Observed results

Recorded 2026-12-13 at `aeebe73` in Chromium 153.0.8010.12 with q8 MiniLM and local-hybrid-v2. Model fingerprint `6ca7b2c13f3f6b5251c3ed468833b7d0806c999cea72837082fe8da0eb0e99fe`. Use this revision for an exact replay. Later changes also count readable names for contact scoring. Removing only the embedding override on newer revisions leaves that context in place.

| Backend | Input | First of 32 | Top three | MRR | Cosine-only first | Cross-task edges |
|---|---|---:|---:|---:|---:|---:|
| MiniLM | Title | 25 | 30 | 0.8682 | 25 | 3 |
| MiniLM | Raw ID | 21 | 30 | 0.7955 | 22 | 13 |
| MiniLM | Alias | 28 | 31 | 0.9297 | 28 | 0 |
| Local | Title | 16 | 18 | 0.5604 | 16 | 0 |
| Local | Raw ID | 15 | 17 | 0.5346 | 12 | 7 |
| Local | Alias | 16 | 18 | 0.5604 | 16 | 0 |

From raw ID to alias, MiniLM improved nine linked-query ranks and lowered none. The rehearsal paraphrase moved from eleventh to first. Local improved seven and lowered eight. It still placed none of the 16 linked paraphrases first. Unlinked control top-one counts held at 8/8 for MiniLM and 4/8 for local. The small sample, paired queries, common date and one fixed UUID draw limit generalization. Cross-task edges are a diagnostic. Some tasks may have genuine conceptual overlap.

All 26 explicit edges matched their labeled endpoints in each arm. No additional reference or recipient pair was detected. Both ID arms ranked the referring source first on all 26 supplemental ID lookups, excluded from the 32 graded queries. Both Chinese source notes had enough text to retain the script guard in every arm. The separate short-label regression in `tests/aliasEmbedding.test.ts` addresses an additional case found during inspection.

The original unmodified 263201f engine produced the same title and raw ranks and edges. The initial alias projection fed preview vectors to the production ranking and graph functions. Running the implemented candidate through the full engine reproduced every projected query rank and edge. No existing held-out corpus, layout simulation or model tuning was involved.
