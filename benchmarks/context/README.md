# Everyday connections

An independent product reviewer froze a 50-note notebook about a radio producer with a pottery studio before examining the graph. It is now a development set. The question was whether opening a note should also show three inferred neighbors. Of 66 MiniLM suggestion slots just 28 supplied additional useful information by those judgments. In 17 of 37 cases that would show suggestions, every suggestion was unhelpful. The fallback produced 12 useful suggestions in 67 slots. We kept Preview focused on intentional links and backlinks.

This trial exposed a graph issue in its own right. Eight of 13 shared-reference edges were irrelevant on each backend. Ordinary capitalized words after a heading, line break or full stop received the same evidence as a named person or organization. A single word in a longer name could also pull unrelated notes together. These scores affect pin attraction even without a recommendation panel.

## Method fixed before the follow-up

- A different reviewer with no access to the project, prior data, results or implementation supplies a second notebook. Freeze its hash before implementation. Hold out its contents until a single paired evaluation. The earlier retrieval and title-navigation splits remain closed.
- Compare the unmodified graph at 4a0458b and a candidate limited to English reference extraction. No changes to weights, embedding model, cutoffs, nomination limits or ranking. Preserve exact explicit links and existing tests. Favor fewer distracting shared-reference pairs on development with no reduction in the count of useful pairs. Check those counts and all inferred pairs again on validation. Record tradeoffs and decline a change that substantially reduces useful connections.
- Both notebooks are synthetic. Each has one author and judge. Pair grades describe usefulness in a reader, a stricter standard than merely sharing a topic. A strong relationship or helpful project context counts as useful. Redundant notes are counted separately. All other unauthored pairs are distracting by default. Judgments can miss valid connections.
- Run the production Markdown parser, capture-order helper and engine with local assets. Each file ID combines a synthetic date and a hexadecimal suffix. Numeric suffixes can change same-day ordering as for legacy line IDs. Verify the requested backend, all vector dimensions and absence of nonlocal requests. Evaluate undirected edges once. Exclude explicit links from suggestions. Order a reader's inferred neighbors by descending returned attraction, then raw cosine, then stable ID. Count both directions where both appear. A reader can have no suggestions.

## Results

Development [before](before-dev.json) and [after](after-dev.json) use 50 notes. The validation [before](before-validation.json) and [after](after-validation.json) use 84 notes, including 53 strong pairs, 21 adjacent pairs, six explicit links and three duplicate pairs. The remaining 3,403 pairs count as distracting. Committed both sets and [checksums](splits.sha) at ef036d7, which has the same parser, layout and engine as 4a0458b. Fixed the change at 1592558, verified the checksums and ran one paired validation. Both engines recovered all three explicit links in development and all six in validation. No additional explicit links appeared.

| Notebook | Engine | Useful inferred | Distracting inferred | Useful shared references | Distracting shared references | Useful among first three |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Development | MiniLM | 14 → 15 | 17 → 14 | 5 → 5 | 8 → 0 | 28/66 → 30/62 |
| Development | Fallback | 6 → 8 | 27 → 21 | 5 → 5 | 8 → 0 | 12/67 → 16/58 |
| Validation | MiniLM | 51 → 54 | 81 → 35 | 43 → 41 | 66 → 9 | 97/205 → 102/171 |
| Validation | Fallback | 46 → 42 | 85 → 54 | 45 → 41 | 67 → 9 | 81/187 → 79/163 |

Shared references are a subset of inferred edges, by the displayed evidence type. The last column counts directed suggestion slots including redundant results. The number of neighbors can change. Redundant inferred edges stayed at three in validation for MiniLM and rose from one to two for fallback.

We retained the change. It sharply reduced accidental connections in both samples. MiniLM preserved all 37 previously connected strong pairs in validation and gained three. For fallback, five strong pairs were lost and one gained. Each engine also lost and gained one adjacent pair. Strong plus adjacent recall on validation changed from 51/74 to 54/74 for MiniLM and from 46/74 to 42/74 for fallback. Removing a strong wrong edge can also let other weak candidates into the graph. The fallback showed 25 new distracting edges and removed 56. The tradeoff warrants another independent study before more rule changes.

The implementation checks sentence and paragraph starts and avoids matching on the fragments of two different full names. One independently capitalized mid-sentence use or a standalone name can support a single-name match. Full names, accounts, links, tags and abbreviations retain their own handling. A unit example for “See Henry” exposed a missed reference after this change. Treating See like other introductory verbs restored that example, with an unchanged development result.

Even after the change, a hypothetical top-three reader panel would have presented only unhelpful suggestions for 23 of 75 MiniLM readers with results and 23 of 64 fallback readers. These samples do not justify a new automatic suggestions panel. This exercise does not retest the primary query benchmark. Do not treat the notebook author’s judgments as observed satisfaction.

## Reproduction

Use the runner from this revision and invoke it from the checkout being evaluated, with dependencies and the same local MiniLM assets installed. It builds into a temporary folder and removes it on completion. Use newly judged splits for future tuning.

```sh
shasum -a 256 -c benchmarks/context/splits.sha
node benchmarks/context/run.mjs dev
node benchmarks/context/run.mjs validation
```
