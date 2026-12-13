# Written references in Markdown

This small diagnostic isolates a specific question. Do two documents explicitly identify the same person, venue, organization, address, handle, website, assignment tag or linked note? Sharing a topic, action or capture time is insufficient. A contact suggestion based only on order does not qualify.

An independent reviewer authored two synthetic Spaces and saved both judgment files and their SHA-256 hashes before running either split. The reviewer had seen an excerpt of the context scorer and a report about paragraph breaks and aliases. This is a targeted stress test with advance judgments. Its error rates cannot predict how often users encounter these problems.

Each JSON row contains a stable key, expected evidence type, challenge group, left Markdown, right Markdown and judgment rationale. Each split contains 80 distinct documents. All 40 left documents precede the right documents in capture order. This separates paired captures and keeps every target available for title resolution. Only the 40 designated pairs of the 3,160 possible unordered pairs are judged. Untested pairs may include real connections.

The harness calls the app’s Markdown parser, then the context index for the entire Space. It checks the selected evidence kind and score in both directions. Expected `reference`, `link`, `tag` and `none` correspond to shared-reference, wikilink, tag and the absence of any such written evidence. A recipient suggestion has no bearing on the result. A positive of the wrong type is recorded separately. The test does not score the exact wording of explanations. It never invokes language models, graph pruning, pin selection, search or the app.

## Reproduction

Use Node with TypeScript support and a checkout containing the app's installed dependencies. Run from this directory and replace the source root with the chosen revision's path.

```sh
shasum -a 256 -c splits.sha
node run.mjs dev /path/to/checkout
```

Reserve the test split until the candidate is fixed. Then run `node run.mjs test /path/to/checkout` once per version. Do not tune against the test split.

## Development baseline

At `c212669`, 32 of 40 pairs had the expected evidence kind. All 14 written references, four links and two tags were recognized. Eight of the 20 unrelated pairs gained unwanted evidence. Four came from an initial verb in a note containing a display alias. Three came from a tag, email or handle inside a code example. One came from different meanings of Mercury. The explanation for Jean-Pierre Castro showed only Pierre Castro, even though the pair's evidence kind was correct. See [the full development run](baseline-dev.json).

## Candidate selection

The first change retained paragraph structure independent of display aliases. It left source and searchable text intact, but excluded inline code, blocks of code and raw HTML nodes from the inference of contacts, URLs, tags and names. It corrected seven development errors. A second change matched Unicode capitalized names as a whole, including hyphens and apostrophes. This corrected the incomplete name explanation without changing the development score. See [candidate development results](candidate-dev.json).

The [focused unit tests](../../tests/contextReferences.test.ts) also check full labels, equivalent accented spellings and different people whose names share a fragment. Both changes are frozen before opening the test split. Shared words with distinct meanings remain a risk. Intentionally quoting a contact in backticks now hides that contact from inferred references. It remains searchable.

## Fixed evaluation

One run per revision on the reserved 40 pairs after freezing `26c2f48`.

| Measure | [c212669](baseline-test.json) | [26c2f48](candidate-test.json) |
| --- | ---: | ---: |
| Correct evidence type | 33/40 | 39/40 |
| Intended references, links, tags | 20/20 | 20/20 |
| Unwanted evidence | 7/20 | 1/20 |

Three alias cases and three code examples accounted for the six corrections. “Apple” used in two senses still produced an unwanted connection. The development and reserved sets share failure patterns. These are rule checks, not evidence of improved multilingual retrieval, pin assignment or general user relevance. Code can still contribute to text similarity through the model.
