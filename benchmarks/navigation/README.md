# Finding a note by title

A clean browser build with the model removed put a reference to “Markov chains” ahead of the document with that title. This is a navigation problem. Keep the underlying engine's scores intact. For unquoted searches, use the current Space's existing title index, move a single exact normalized title to the first row and show “Title” in place of a score. This study gave no special treatment to duplicate titles, prefixes, quoted snippets or recent captures. The later [interrupted titles study](prefixes/README.md) evaluates one additional navigation rule separately.

An independent agent wrote both synthetic collections and acceptable destinations from the scenario description without reading the search implementation, other fixtures or results. English, Korean, Traditional Chinese and Markdown examples include known titles, ambiguous searches with multiple acceptable destinations, and ordinary questions. Both sets of questions and judgments and the runner were committed in 95345de. The validation file hash was recorded with the comparison results in b70b6ad. Changed the interface after the development run and fixed the candidate at d507118 before running the validation pair once. The comparison build was f077d1c, which already includes the measured engine work. This experiment is separate from the [engine benchmark](../semantic/RESULTS.md).

The runner starts a loopback production preview with a new disposable profile, checks the active engine, blocks off-origin requests, types each query in the app and inspects the first five selected cards via the arrow keys. It scores the first acceptable destination. MRR@5 counts a miss as zero. The JSON files preserve counts, Chromium version and SHA-256 of each split.

| Set | Engine | Titles first | Ambiguous first | Other first | All first | MRR@5 | Any in top 5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Development, 34 notes | MiniLM | 10 → 13/13 | 6/6 | 5/10 | 21 → 24/29 | .819 → .871 | 27/29 |
| Development | Fallback | 8 → 13/13 | 4/6 | 4/10 | 16 → 21/29 | .690 → .782 | 25/29 |
| Validation, 36 notes | MiniLM | 11 → 15/15 | 5/5 | 8/10 | 24 → 28/30 | .886 → .953 | 30/30 |
| Validation | Fallback | 8 → 15/15 | 5/5 | 5/10 | 18 → 25/30 | .754 → .882 | 29/30 |

Unpaired cells are unchanged. Queries intentionally overrepresent navigational intent. One synthetic author wrote both sets. Users can intend something different from a note's exact title. No gain here establishes better paraphrase handling, cross-language transfer or user satisfaction. IME, immediate Enter, quotation marks, duplicate titles and selection history have separate regression tests.

With dependencies and verified local assets installed, build the chosen revision into a disposable directory. From this checkout run the following, setting CHROMIUM_PATH if needed.

```sh
node benchmarks/navigation/run.mjs /absolute/path/to/dist dev
node benchmarks/navigation/run.mjs /absolute/path/to/dist validation
```
