# Local search and graph evaluation

We froze the two synthetic Spaces at `6894a67`, evaluated the original engine at `e02461b`, used the development split to compare candidates and froze the integrated engine at `eddd082` before evaluating the held-out candidate once. Each evaluation uses three repetitions to check repeatability and summarize timing. The bundled MiniLM weights, WASM runtime and both judgment files have matching SHA-256 hashes across revisions. See the [runner and methodology](README.md) and [raw results](results/).

The two sets use different texts and judgments but share an author and the same sequence of seven intent categories across 36 queries. Baseline aggregates, including breakdowns by intent, were visible before development. The held-out candidate check was therefore only partly blind. Later navigation, identity and parsing changes have separate targeted evaluations. The tables here describe the locked API comparison.

## Retrieval and relationships

Each row compares the original and selected implementations on the same Space. Each Space has 64 notes and 36 queries. Only the MiniLM rows use the real Transformers.js worker. The fallback rows compare deterministic local-hybrid-v1 with v2. The benchmark calls the unquoted search API directly.

| Space and backend | Precision@5 | Recall@5 | nDCG@5 | MRR |
| --- | --- | --- | --- | --- |
| Development, MiniLM | .256 → .272 | .782 → .847 | .744 → .856 | .759 → .884 |
| Development, fallback | .156 → .217 | .479 → .685 | .451 → .733 | .509 → .788 |
| Held-out, MiniLM | .233 → .250 | .690 → .773 | .698 → .810 | .733 → .854 |
| Held-out, fallback | .150 → .217 | .472 → .718 | .465 → .746 | .530 → .810 |

| Space and backend | Intended edges found / 21 | Unwanted edges / 28 | Judged pair accuracy | Marked singletons with any edge / 11 |
| --- | --- | --- | --- | --- |
| Development, MiniLM | 13 → 13 | 12 → 3 | .592 → .776 | 5 → 2 |
| Development, fallback | 9 → 9 | 6 → 2 | .633 → .714 | 3 → 2 |
| Held-out, MiniLM | 14 → 14 | 13 → 4 | .592 → .776 | 5 → 3 |
| Held-out, fallback | 8 → 8 | 4 → 2 | .653 → .694 | 5 → 4 |

Held-out MiniLM nDCG@5 improved on exact text (.761 → .961 across ten queries) and ambiguity (.808 → .882 across five). The nine paraphrases remained at .932. The single tail query went from 0 to 1. The four cross-language probes scored **zero** under both backends in both held-out runs. Korean and Traditional Chinese same-language gains depend on matching written terms. They provide no evidence of reliable translation.

An independent audit found 42 → 45 judged positives among 180 top-five slots. Only 57 positives were labeled across the 36 queries, so the highest possible Precision@5 here is .317. The candidate's 45 hits were already in its top three. Exact text and the lone tail probe explain about 75% of the total nDCG gain. The tail query and an exact identifier query target the same document. The measurements support better lexical retrieval on this collection. Longer documents need a broader study. The retained primary runs have aggregate metrics, which cannot rule out losses on individual queries.

Graph counts cover direct links between judged pairs. They leave many pairs unjudged. Total held-out MiniLM edges fell from 48 to 28. Some useful links could have been lost, especially between CJK paraphrases with no shared characters. Seven of 21 judged related pairs still lack a direct edge. A single evaluator wrote both synthetic sets using similar intent distributions. Further work needs fresh, independently judged material.

Only 49 of 2,016 possible undirected pairs were graded. Ten of the 28 candidate edges remain ungraded. These figures belong to the frozen primary engine. The later studies of [references](../references/README.md), [everyday links](../context/README.md), [title lookup](../navigation/README.md) and [unfinished titles](../navigation/prefixes/README.md) have separate data and endpoints.

## Performance and cost

Chromium on an M5 Pro, medians across three synthetic 64-note runs per configuration. All times are milliseconds. Index includes worker startup, inference, graph and headless settlement. Warm reload starts from a parsed cache with a warm worker. Rebuild also uses a warm worker. The last column is median peak sampled renderer RSS, in decimal MB. These measurements exclude Tauri, filesystem I/O, DOM rendering and application launch.

| Space and backend | Index | Warm reload | Edit | Rebuild | Query p50 | Query p95 | RSS MB |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Development, MiniLM | 13583.5 → 2187.9 | 47.3 → 12.5 | 52.0 → 18.0 | 12039.9 → 795.8 | 4.3 → 4.4 | 7.4 → 7.6 | 1543 → 641 |
| Development, fallback | 60.8 → 21.4 | 48.7 → 11.2 | 41.8 → 6.0 | 48.2 → 7.2 | 0.0 → 0.1 | 0.1 → 0.2 | 134 → 122 |
| Held-out, MiniLM | 12704.6 → 2176.2 | 46.3 → 12.6 | 52.7 → 20.7 | 11139.0 → 759.1 | 4.1 → 4.5 | 6.9 → 8.1 | 1506 → 643 |
| Held-out, fallback | 56.7 → 21.0 | 44.0 → 8.0 | 37.8 → 5.1 | 41.1 → 5.1 | 0.0 → 0.1 | 0.2 → 0.4 | 131 → 121 |

A single long document used to force padding of all the short notes to its token length. The synthetic workload deliberately amplifies that cost. The lexical step increased measured query latency and retained main-thread heap growth (held-out MiniLM 1.49 → 1.69 MB). The fallback cache grew from 215 to 230 kB on held-out data as 12 zero vectors became nonzero. Query measurements near the timer resolution are imprecise.

## Development experiments

- One model request per distinct input gave a development rebuild median of 798 ms. Grouping up to twelve short notes of similar length with long notes kept separate took 1279 ms. The respective cosine-only nDCG@5 scores were .741 and .751. One-at-a-time inference avoids padding and keeps q8 outputs independent of neighboring batch members. It also bounds obsolete work after edits.
- We replayed the single-input development cosine scores, rounded to five decimals, with lexical candidates. The table below is exploratory. It uses the earlier fallback vectors and fixture-key tie breaks. The tables above use the integrated engine and actual IDs.
- Reciprocal rank fusion gave the best fallback score in that experiment, but neural paraphrase nDCG@5 dropped from .943 to .849. The selected [hybrid score](../../docs/SEMANTIC_ENGINE.md#search) kept it at .977 with better overall MiniLM ranking.
- The fallback projection had derived the feature sign from a bit already fixed by the hash bucket. Using a high bit removed systematic positive collisions on unrelated generated paragraphs. The resulting development score (.733) was slightly lower than that of an experimental Unicode-only variant (.745). We kept the corrected sign to avoid manufacturing links. [Regression tests](../../tests/fallbackEmbedding.test.ts) check 24 seeded paragraph pairs and non-Latin terms.
- We kept the graph thresholds unchanged. Explicit evidence, conservative script matching and disambiguation of account/contact notes reduced false links without reducing the count of judged positives on development data.

| Development reranking experiment | MiniLM nDCG@5 | Earlier fallback nDCG@5 |
| --- | --- | --- |
| Cosine only | .741 | .451 |
| Cosine plus phrase boost | .803 | .679 |
| Cosine plus BM25 boost | .776 | .719 |
| Reciprocal rank fusion with lexical matches, constant 30 | .826 | .762 |
| Phrase priority plus term coverage | .850 | .729 |
| Phrase priority plus coverage and BM25 | .856 | .743 |

## Graph scaling

Node 25.9.0, deterministic fallback, no worker, DOM, physics or disk. [Cold graph](graph.mjs) measures the complete `computeKingEdges` call including document vectors. The same scorer builds the full Space graph. Times in ms are medians of three fresh engines in one warmed process. The shared-tag case stresses a former whole-Space frequency scan inside every pair. The varied case uses seeded pseudowords. Identical notes benefit from deduplicated inputs. Edge counts differ between revisions, as shown in the raw results.

| Workload | 100 notes | 500 notes | 1,000 final only | 5,000 final only |
| --- | --- | --- | --- | --- |
| Shared tag | 118.80 → 4.44 | 11358.92 → 46.86 | 156.30 | 4013.66 |
| Varied | 26.72 → 3.14 | 640.01 → 36.79 | 129.37 | 3024.18 |
| Identical | 20.87 → 0.87 | 485.60 → 12.10 | 42.80 | 1166.53 |

The [incremental replay](replay.mjs) instead calls `processNotes` with app-style deferred layout. Each size starts a fresh engine. Initial population is one observation. Other times are medians of five rounds in the same engine, each appending one untagged note. The starting notes share a tag. Edits retain its frequency, order and all other global relationships.

| Starting notes | Initial ms | Unchanged ms | One edit ms | Append ms |
| --- | --- | --- | --- | --- |
| 500 | 55.41 | 2.27 | 3.68 | 2.49 |
| 1,000 | 153.59 | 4.85 | 6.97 | 5.19 |
| 5,000 | 3557.61 | 25.62 | 46.66 | 25.55 |

Full scoring remains quadratic. Reordering, deleting notes, changing global context, or editing a highly nominated hub can require a new full scan. Browser runs also yield between chunks of work. Use the [spatial benchmark](../spatial/README.md) for separate layout measurements.
