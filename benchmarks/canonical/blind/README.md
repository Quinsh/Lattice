# Visible link labels and Korean spelling

A reviewer found a title starting with a visible wikilink label could be ignored when deciding whether a prefix had one destination. A complete phrase crossing the label could also lose to a partial match. Separately, the graph could suppress a pair of visually identical Korean notes while connecting unrelated ones written with decomposed Hangul.

The reviewer wrote and hashed [new synthetic cases](cases.mjs) before seeing the fix. These exercise the two reported failure patterns, including controls for escaped brackets, inline code, punctuation, Markdown destinations, hidden link IDs, competing titles and mixed Unicode forms. The implementation author saw the original reproductions and received the new checksum before the test. New answers and baseline outcomes stayed private until the candidate was locked. The earlier relevance, graph and navigation splits stayed closed.

## Protocol

The [runner](run.mjs) builds a [temporary client](client.mjs) with Vite, uses a loopback preview and loads each backend in a fresh Chromium context. It rejects off-origin page requests, unexpected backends and invalid vectors. Each of the 18 small Spaces gets an independent index. Only synthetic Markdown, queries and the selected backend reach the client. The two evaluations use the same 63 notes and questions, browser version, quantized model and WASM. Each snapshot runs once per backend.

- Fourteen Spaces contain 35 queries. Compare the title decision, including decisions to promote nothing, and the entire set of whole-phrase and literal substring matches. A separate call with cosine fixed to zero isolates the lexical phrase rule. Only an exact or whole-phrase match can reach .8 with the current scoring formula. Literal matching calls the same text helper used by quoted search.
- For 32 queries, also check the first result with actual embeddings and production title helpers. The intended title wins when specified. Otherwise any whole-phrase match is acceptable. Three controls have no preferred first result. These checks exercise the parser, engine and ranking helpers directly. They exclude rendering, typing and selection timing.
- The remaining four Spaces contain 24 judged Korean pairs. Check whether the graph permits text similarity for each. For 23, also compare actual direct edges. One pair shares a written cue and has no assumption about model strength.

## Paired results

| Check | MiniLM | Local fallback |
| --- | ---: | ---: |
| Title decisions | 24 → 35/35 | 24 → 35/35 |
| Whole-phrase sets | 21 → 35/35 | 21 → 35/35 |
| Literal substring sets | 35 → 35/35 | 35 → 35/35 |
| First acceptable result | 21 → 32/32 | 23 → 32/32 |
| Korean text eligibility | 15 → 24/24 | 15 → 24/24 |
| Korean direct edges | 15 → 23/23 | 18 → 23/23 |

Compare [cb5e931](baseline.json) with [11e5b06](candidate.json). No judged outcome regressed. The result files include the input and asset digests, source digests, complete ranks and pair records. Failure indices refer to one-based Space and question or relation positions in the judgment file.

The reviewer knew the two failure modes before writing these tests. The cases deliberately stress them. Several queries share the same notes, and one author supplied all judgments. The check supports these specific fixes and gives no prevalence estimate, general relevance score or evidence of translation ability.

## Reproduction

Use the same runner for both source trees. Install the locked dependencies and local model in each and set `CHROMIUM_PATH` if needed. From this directory, supply the path to the chosen source tree.

```sh
node run.mjs /path/to/checkout
```

The runner verifies [the judgment digest](splits.sha) before evaluation. Use new independently judged examples before any further tuning.
