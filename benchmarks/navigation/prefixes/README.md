# Interrupted note searches

These two fictional notebooks use different subjects and independently written notes. Use the development Space to explore changes. Keep the test Space and its judgments out of tuning. The SHA-256 manifest fixes the original JSON bytes before evaluation.

| Space | Notes | Queries | title | ambiguous | other |
| --- | ---: | ---: | ---: | ---: | ---: |
| prefix-dev | 43 | 34 | 17 | 6 | 11 |
| prefix-test | 43 | 34 | 17 | 6 | 11 |

Each query describes one search within its own Space. Any key in its targets is an acceptable destination. Target order carries no preference.

- **title** captures a writer who remembers the start of a particular first line and pauses partway through typing. Markdown heading marks are omitted and case can vary. Some notes are just a short line.
- **ambiguous** leaves several first lines compatible with what the writer has entered. Each continuation is plausible at that point.
- **other** includes questions, paraphrases, terms found in the body, and complete words that also begin an unrelated title. In the latter cases the intended sense is the complete word. The query alone cannot always reveal that intent.

The sets deliberately overrepresent shared beginnings and misleading matches. English, Korean and Traditional Chinese are included in unequal proportions. There is one author's judgment per query, no observed typing history and no measure of user preference among acceptable answers. These small examples probe specific behavior and cannot estimate how often it occurs in real notebooks.

## Protocol

A product reviewer saw a partial destination query put the desired title ninth. An independent agent received that one example and wrote both new Spaces without seeing the implementation or other experiments. The [browser runner](../run.mjs) records ranks in query order. A zero is a miss in the first five. With both production builds, use the same Chromium, actual bundled MiniLM and forced local fallback.

```sh
node benchmarks/navigation/run.mjs /path/to/dist prefix-dev
```

Evaluate a title prefix only if incomplete destination searches leave room to improve. Prefer a rule that helps both engines without sacrificing full phrases or ordinary content queries. Compare ambiguous queries separately. Freeze the candidate before using `prefix-test` once per build and report all losses. Leave the original full-title study and model scores alone.

## Development decision

Comparison build 67da04b already has full-title lookup. In both engines “bal” and “Jingl” missed the desired first line in the first five. A unique first-line prefix alone would also send “ham”, “bus” and “dog” to Hammock, Business cards and Dogwood ahead of complete words. Instead consider only a prefix that ends inside a word with at least three letters or numbers in the query. Require one visible first line and no whole phrase elsewhere in the ranked text or Markdown. Retain native substring matching for CJK. The UI marks the row “Title”. This changes neither similarity scores nor quoted, offline text-only or recent searches.

On development, titles first went from 15/17 to 17/17 with MiniLM and 13/17 to 17/17 on fallback. Ambiguous and other ranks did not change. Overall top one went 31 → 33/34 and 28 → 32/34, MRR@5 .922 → .980 and .868 → .963. Freeze this rule for the separate test Space.

## Held-out result

Each build ran once against the precommitted 43-note test Space after 0b49cf7. The per-query vectors in [before](test-before.json) and [after](test-after.json) show no losses. On MiniLM two title misses moved to first. On fallback three lower ranked titles and two misses moved to first. All other first acceptable ranks stayed unchanged.

| Engine | Titles first | Ambiguous first | Other first | All first | MRR@5 | Any in top 5 |
| --- | --- | --- | --- | --- | --- | --- |
| MiniLM | 15 → 17/17 | 5/6 | 8/11 | 28 → 30/34 | .844 → .903 | 30 → 32/34 |
| Fallback | 12 → 17/17 | 5/6 | 6/11 | 23 → 28/34 | .733 → .848 | 28 → 30/34 |

A unique interrupted prefix could still be an unrelated term, or the user could want a title even when a body has a complete match. Ambiguous titles and four fallback queries without any acceptable result in the first five remain difficult. This is UI navigation on tiny synthetic Spaces. It gives no evidence of better embeddings. Keep the rule scoped to the ranked UI and re-evaluate on new examples before broadening it.
