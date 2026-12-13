# Lattice semantic engine and spatial layout

Lattice treats one Space as a notebook. Each active Markdown document gets one card. Notes from different dates can be neighbors. A model supplies similarities. Explicit links and context can strengthen those connections, and a small set of neighbors determines the visible threads. A separate pass chooses each floating card's strongest pin. All inference, indexing and retrieval run locally.

See the [semantic benchmark](../benchmarks/semantic/README.md), [measured results and limitations](../benchmarks/semantic/RESULTS.md) and [spatial benchmark](../benchmarks/spatial/README.md). The results distinguish the bundled ONNX worker from the deterministic fallback.

## From Markdown to the canvas

1. [Storage](../src/storage.ts) parses full documents and legacy journal entries into [`AtomicNote`](../src/engine/types.ts) objects. `markdown` preserves the source, `text` is flattened prose, and `previewText` retains visual line breaks. Item and paragraph boundaries keep words separate. Very deeply nested Markdown can fall back to plain text. [`SpaceSession`](../src/spaceSession.ts) owns the loaded documents, authored layout and active set. Archived notes retain their Markdown but leave this set.
2. [`useSpaceIndex`](../src/useSpaceIndex.ts) creates one [`LatticeSemanticEngine`](../src/engine/semanticEngine.ts) per mounted Space. Only the stateless inference service is shared. Each engine has its own vectors, staged updates, graph and cache queue. [`embeddingIndex.ts`](../src/engine/embeddingIndex.ts) validates cached entries and prepares replacement snapshots.
3. [`contextScorer.ts`](../src/engine/contextScorer.ts) describes each note once per pass. [`wikilinks.ts`](../src/engine/wikilinks.ts) resolves links for the graph, reader and backlinks. [`graphScorer.ts`](../src/engine/graphScorer.ts) produces sparse edges and an independent source of full-precision pin scores.
4. [`semanticEngine.ts`](../src/engine/semanticEngine.ts) derives connected components and seeds known positions. The app sets `deferLayout: true` so [`SpaceMap.tsx`](../src/SpaceMap.tsx) settles the cards using measured dimensions and [`physics2d.ts`](../src/engine/physics2d.ts). Headless callers default to estimated dimensions and immediate settlement.
5. [`SpaceSearch`](../src/SpaceSearch.tsx) reads the index. It neither creates query cards nor updates the graph or stored positions.

## Embedding and fallback

The app requests `Xenova/all-MiniLM-L6-v2` in `useSpaceIndex.ts`. [`WebWorkerEmbedder`](../src/engine/embedder.ts) dispatches to [`embeddingWorker.ts`](../src/engine/embeddingWorker.ts). The worker allows only local models, loads quantized q8 ONNX weights from `/models/` and single-threaded ONNX Runtime Web WASM from `/ort/`, then applies mean pooling and L2 normalization. Inference stays on the device. The worker disables Transformers.js browser and WASM caches. A stale, unversioned browser copy must never substitute for the current model package. The options menu shows the active model after indexing.

The [source setup script](../scripts/download-model.mjs) pins the [evaluated MiniLM revision](https://huggingface.co/Xenova/all-MiniLM-L6-v2/tree/751bff37182d3f1213fa05d7196b954e230abad9). It verifies the SHA-256 of all six files before reusing or replacing them. Run `npm run check:offline` after a web build to compare the bundled inputs and ONNX module and WASM against the expected files. A clean checkout lacks the ignored weights, so obtain them before building a neural bundle. The fallback requires no download at runtime.

`prepareModelInput` uses the NFC-normalized parsed text, strips leading task markers and list bullets, collapses whitespace and retains at most 2,048 UTF-16 code units. The model tokenizer can truncate further. Capture date and task state are excluded as independent features. Retrieval can match literal text, terms and links beyond this window. Semantic similarity still uses one prefix embedding per document. Two long documents with the same introduction can therefore receive identical vectors.

| Backend | Dimensions | Graph threshold | When used |
| --- | --- | --- | --- |
| `Xenova/all-MiniLM-L6-v2` | 384 | .26 | Bundled desktop and browser model |
| `local-hybrid-v2` | 384 | .34 | Fallback for unavailable inference, default for standalone engine construction |
| `Xenova/bge-small-en-v1.5` | 384 | .56 | Existing experimental configuration only, excluded from these results |

The `local-hybrid-v1` configuration name remains accepted and selects v2. Its cached vectors are incompatible. [`LocalHybridEmbedder`](../src/engine/embedder.ts) combines normalized feature projections, then normalizes their weighted sum. Concept anchors have weight 1.4, unigrams 1.0, word bigrams 0.5 and character trigrams and four-grams 0.7. It uses Unicode letters, neighboring CJK characters, light English stemming and opaque email or handle tokens. Independent bucket and sign bits prevent hash collisions from always increasing similarity. A note without recognized features can have a zero fallback vector. Cosine with a zero vector is defined as zero.

A single variable-length batch previously padded every note to the longest token sequence. Dynamic quantization could also change a note's vector when a different note changed. The bridge now processes each distinct missing input separately. This keeps incremental and rebuilt inputs comparable and limits how much already-dispatched work survives cancellation. See the [development experiments](../benchmarks/semantic/RESULTS.md#development-experiments) for comparisons with length-bucketed batches.

### Failure handling

- The worker has a 10-second startup deadline and a 30-second request deadline. Worker termination rejects pending requests and frees timers. Aborting one request removes its listener and ignores late output. It does not stop an already running WASM computation.
- Each index job prepares a private snapshot. Only the current generation can publish it. Canceled jobs may provide completed vectors to the next job in that Space when both the normalized text and revision agree. A forced rebuild computes all inputs.
- An unavailable worker or failed document inference switches to the deterministic fallback. If the revision changes partway through indexing, Lattice stages the complete Space under one revision. Queries cannot combine models. A rejected query can use literal search while leaving valid document vectors intact. After a fatal worker error or transport timeout, open Spaces restage the complete index in the fallback. Slower queries offer literal matches after 500 ms.
- A cache matching the requested model, dimensions, active IDs and all current input hashes can supply a graph before worker startup finishes. Search remains in text mode while the worker starts. Failed startup reprocesses those notes under the fallback. A cache miss goes through the ordinary indexing path.

## Search

An empty search shows the eight most recent active captures. A query wrapped in straight or curly double quotes uses [literal substring matching](../src/searchText.ts) across prose and Markdown. That path also works during indexing and after a retrieval failure. Unquoted search normally runs after 120 ms of inactivity or immediately on Enter, outside IME composition. The query is capped at 2,048 UTF-16 code units. Each search session discards old responses on edits or close. A temporary preview camera centers a result. Closing restores the prior view. The reader can highlight the first literal match within a rendered text node. Its transient history can return to the selected search result. Closing the reader clears the query.

For unquoted search, [`rankByRelevance`](../src/engine/lexicalSearch.ts) combines cosine with full-document lexical evidence. Graph thresholds and context rules do not filter search. The API returns all active notes ordered by query-relative relevance. Use the score to compare results within one query.

1. Normalize text with NFKC, lowercasing and whitespace folding. Match complete phrases in prose, rendered aliases and raw Markdown, including link destinations. Aliases can complete a phrase across a link without counting the text twice in BM25. Require word boundaries for alphabetic queries except those containing CJK characters. Count Unicode content tokens in prose, skipping common English function words. Use overlapping character pairs for CJK runs.
2. Compute IDF over this query's notes. For a term in $d$ of $N$ notes, $w=\ln(1+(N-d+0.5)/(d+0.5))$. Let $W$ be the sum of these weights over distinct query terms. Coverage $C$ is the fraction of $W$ present in the note.
3. Compute a length-adjusted BM25 contribution for term frequency $f$ and document length $L$, with average length $\bar L$.

   $$ B=\frac{1}{W}\sum w\frac{2.2f}{f+1.2(0.65+0.35L/\bar L)} $$

   When no content terms remain, both lexical components contribute zero. For cosine $s$, the ordinary blend is

   $$ h=s+(1-s)(0.25C+0.15B). $$

4. An exact document scores 1. A phrase scores $0.8+0.2\max(0,s)$. When any phrase matches, all other notes score $0.8h$. Otherwise they score $h$. Exact and phrase matches win ties, then note ID breaks remaining ties. A query with no lexical matches keeps its cosine order.

At the UI layer, [title navigation](../benchmarks/navigation/README.md) places a single unambiguous normalized full-title match first for an unquoted query. This also works in text mode. In ranked results only, an [interrupted first line](../benchmarks/navigation/prefixes/README.md) can also go first if the query ends mid-word, contains at least three letters or numbers, identifies one title and has no whole phrase match in the text, displayed aliases or Markdown. Ambiguous starts, code-like queries and CJK substrings keep their ranked order. A hyphen, underscore or period joining two parts of a longer identifier prevents a partial phrase hit. A Korean particle may follow the code without a space. Its numeric portion must still match exactly. The UI shows “Title” instead of a score. Neither lookup changes engine scores, pin gravity or link resolution. A [code-like query](../src/engine/lexicalSearch.ts) with no exact phrase or title match can still return ranked suggestions. The camera stays put until a selection. Return pressed during ranking cannot open an unseen suggestion for a missing code.

The [independent Unicode and alias tests](../benchmarks/canonical/blind/README.md) cover visible title ambiguity, phrasing across aliases and composed and decomposed Korean. Written cues use NFC before extracting character pairs. Authored Markdown keeps its original spelling.

Document features live in a weak map keyed by note identity and checked against current source strings. Queries and query vectors never enter the persistent index. Search scans the current notes and sorts the results. No approximate nearest-neighbor database or remote reranker is involved.

## Graph and constellations

### Text and context

For cosine $s_{ij}$ and the model's threshold $t$, the calibrated text attraction is

$$ T_{ij}=\max\left(0,\frac{s_{ij}-t}{1-t}\right). $$

With context rules enabled, a recovery or account note has no text pull toward an outreach action or bare contact. Two mostly CJK notes also need a shared written cue, normally a bigram. This limits links between unrelated notes that collapse to similar unknown tokens in the English model. It may suppress legitimate paraphrases. Independent context evidence still applies.

The context score $C_{ij}$ takes the strongest available rule. The engine combines the two scores as $a_{ij}=\max(T_{ij},C_{ij})$.

| Evidence | Score and conditions |
| --- | --- |
| Wikilink | .92 for a resolved `[[target]]` or `[[target\|alias]]`. The link survives nomination pruning and consumes no slot. |
| Recipient | .72 divided by the number of competing outreach notes, multiplied by an order factor. A bare contact can contain an email, handle, phone number or street address and up to three extra words. Recovery and account cues disqualify the pair. |
| Shared reference | .65 for matching email, handle, specific URL host, capitalized name, entity or acronym. Common starters, generic domains and markers such as TODO are excluded. |
| Hashtag | .45 divided by the number of notes carrying the shared tag. The rarest shared tag wins. Repeated tags in a single note count once. |

The recipient factor is 1 when order is unknown or the contact follows by up to four captures, .78 for a later contact, .65 for up to four captures earlier and .5 otherwise. These are heuristics. A short action with several nearby addresses can still be ambiguous.

Single English capitalized words need at least one standalone or independent mid-sentence use. Paragraph starts, capital letters after punctuation and fragments of two different full names are weak evidence. Names preserve accented letters, hyphens and apostrophes. Paragraph boundaries survive even if a wikilink has a display alias. Code examples and raw HTML nodes remain searchable but supply no inferred references, tags or contacts. For these documents and aliases the parser can supply a separate `contextText` to the scorer. Deliberately quoting a name in backticks can therefore suppress a connection. The [Markdown references check](../benchmarks/references/README.md) covers both real and spurious matches. The [everyday connections study](../benchmarks/context/README.md) reports both the reduction in accidental matches and the fallback recall tradeoff. This is a heuristic, with no separate named-entity model.

### Link resolution

The Markdown walker ignores ordinary link nodes, code, escaped openers and pathological inputs that require plain-text fallback. It resolves the target within the Space in this order. Archived names and IDs participate in disambiguation. Only active notes can be link destinations, sources of backlinks or graph endpoints.

1. An exact document ID, preserving filename case. Titles remain case-insensitive.
2. A unique cleaned first line, including a plain Markdown heading.
3. Unique full text.
4. A unique title prefix of at least three characters ending at a word boundary.

For example, `[[Car]]` cannot force an edge to “Cargo”. Two notes titled “Car” leave the target ambiguous. Accepting a suggestion always inserts its ID with a readable alias, including when the only competing name is in the current draft. A daily journal line has only a positional ID. The picker therefore adds the original line fingerprint to its target, as in `[[2026-12-01@0#040e227775e3bfe9|Budget]]`. A shifted or unavailable row leaves that alias inactive. A saved numbered revision can still match using its original layout fingerprint. Handwritten IDs without a fingerprint retain the old positional behavior. GFM table cells escape the alias separator. Missing document IDs remain unresolved even if a title matches the filename. With “Budget” archived, a handwritten `[[Budget]]` cannot silently switch to “Budget cuts”. The reader, graph and Auto place share this index. Archived targets appear as text with an explanatory tooltip. A legacy title link does not guarantee identity across arbitrary future renames or external file deletion. Use an ID and alias to keep the target stable. Cards, excerpts and backlinks display the alias. Source Markdown and lexical search retain the target. For document IDs with a parsed alias, the model and script detection use the visible words. This avoids feeding a string of UUIDs to the English tokenizer. The reference scorer keeps brackets around a linked alias, so the ID cannot inflate a bare contact’s extra word count or introduce a shared name. [The paired input test](../benchmarks/aliases/README.md) measures the trade-off. Plain title links and code examples keep their existing model inputs. Repeated links to the same destination become one outgoing reference, and self-links add no graph edge.

The storage parser extracts targets once from each document’s Markdown tree. A weak map keyed by note object holds only its source and raw targets. A changed source invalidates that entry. Renames, archives, duplicate titles and moved rows still trigger fresh destination resolution. For shorthand, binary search finds the start of a matching range in the normalized titles. Scan just that range for unique whole-word prefixes. [Link indexing measurements](../benchmarks/performance/README.md#rebuilding-links-after-an-edit)

### Sparse edges and exact pin scores

A note nominates up to three automatic neighbors by default. Attraction below .10 creates no candidate. Scores from .10 up to .22 require both notes to nominate one another. At .22 or above, one nomination suffices. Explicit links always survive. Rounded edge scores and evidence are for the graph. Pin assignment uses full-precision attraction and raw cosine before nomination limits.

The engine builds connected components of the undirected graph. A component with at least two members becomes a `TopicCluster` whose ID derives from the smallest member ID. A deterministic color follows that ID. The label prefers shared references, then a short phrase from the highest weighted-degree note. This is a connectivity heuristic. One bridge can join two loose topics.

The exact first pass compares each pair once, with cached vector norms. Automatic nomination storage is bounded by $O(Nk)$ for $k$ slots, plus explicit links. Up to 128 notes, the engine also materializes qualifying pin candidates. Larger Spaces retain the strongest two pin matches per floating row during the graph pass. Moving a pin reuses these exact scores. A new pin challenges every qualifying row. Releasing a leader can reveal its runner-up. If neither stored candidate remains, the row can require a full scan. This avoids allocating a dense pair matrix. The [pin benchmark](../benchmarks/performance/pins.mjs) compares winners and changed followers as well as computation time. Large browser passes yield between groups of rows for input and cancellation. A newer Auto place request, a cancelled placement or unmount aborts the prior run at a yield point. The [burst test](../benchmarks/performance/placement.mjs) validates the final graph against an uninterrupted run.

For large passes with predominantly distinct vectors, the scorer transposes up to 1,024 candidate vectors at a time (3 MiB of double-precision components). The same component order is used for each dot product. Short updates and repeated vectors take the scalar path. The [paired graph benchmark](../benchmarks/performance/graph.mjs) checks matching edges, nomination scores and a sample of strongest pins.

For a large Space with stable ordering, the engine can reuse unaffected shortlists. It recomputes edited rows and former neighbors that nominated them, then compares edited candidates against other lists. Appends use the same mechanism. Deletions, reorders, changes in tag frequencies, outreach count, resolved link endpoints, nomination cap or threshold, and edits touching more than a third of rows can force a full pass. Worst-case scoring remains quadratic. The [incremental replay](../benchmarks/semantic/replay.mjs) isolates a favorable case.

## Settled Gravity

The app measures card rectangles before placement. `seedCloud` spreads unplaced notes over a golden-angle spiral scaled by mean card dimensions, blending in known neighbor positions. A few missing cards among saved ones use `seedPosition`. A single new capture starts near the current view center. The initial layout runs up to 90 instant ticks. A current settled layout reopens at its saved coordinates, with collision repair for changed dimensions. Filtering retains live positions.

Solves of at least 300 cards at startup, or 100 cards during interaction, run in a separate [layout worker](../src/engine/layoutWorker.ts) with geometry, IDs and edge weights. If it fails, [settleLayout](../src/engine/settleLayout.ts) yields between groups of ticks on the main thread. A single expensive tick can exceed the 8 ms target. At 1,500 active cards and above, or with Reduce Motion enabled, dragging moves only the held card until release. Smaller animated maps keep live gravity during the drag. After release, pinning, editing or Auto place, the app solves a fixed destination. [Layout motion](../src/layoutMotion.ts) interpolates to that destination in at most 480 ms of animation time. Reduce Motion and large Spaces skip interpolation. Display timing does not affect the target for the same starting geometry and velocities. Cards can cross during travel.

Each floating card chooses its strongest qualifying pin, if any. Even a tiny positive score difference determines the winner. A tie favors higher raw cosine, then the smaller ID. Pin coordinates do not affect ranking. Only the winner attracts the card. Other pins still provide clearance. Attractive springs between floating notes assigned to different pins are suppressed. For a card following a pin, each floating neighbor's attractive force scales by .5 divided by the number of floating neighbors.

Dragging a settled pin records its original neighborhood. When the pin remains the same winner for its followers, the Space can translate that group together. It first checks that the swept area is clear of other cards, that no loose peer pulls across the boundary and that the move would not put a follower nearer a competing pin than its winner. Otherwise, it solves from the pre-drag positions so pointer detours do not rearrange the map. See [pin movement checks](../tests/movingPin.test.ts).

For unit direction $(u_x,u_y)$ between two axis-aligned cards and gap $g$ (14 at default spacing), the required directional clearance is

$$ b_{ij}=\min\left(\frac{(w_i+w_j)/2+g}{\max(|u_x|,.05)},\frac{(h_i+h_j)/2+g}{\max(|u_y|,.05)}\right). $$

The preferred distance is $L_{ij}=b_{ij}+\ell(0.15+3e^{-4.5a_{ij}})$, with $\ell=38$ for ordinary notes and 48 for Auto place pinned pairs at default spacing. The peer spring uses a bounded force

$$ F_{ij}=\kappa\frac{a_{ij}^2}{a_{ij}^2+0.22^2}R\tanh((d_{ij}-L_{ij})/R). $$

The destination solver uses $R=220$ and $\kappa=.14$. Live drags use $R=120$ and $\kappa=.0045$. A card following a pin steers around obstacles and can travel faster when far from the target.

At the end of a solve, a follower still blocked by another pin at twice its preferred distance can [try up to 24 clear positions](../benchmarks/spatial/README.md) around its winner. It starts on the original approach side. It must move closer without displacing any other card. If all positions are occupied, the solver leaves the follower in place. The stepwise API can add up to 90 ticks of visual interpolation after the physics budget. The app uses its own short animation to the instant solver’s destination.

- Normal app layout sets short-range repulsion to $90$ times node distance. Auto place gives pinned pairs a range of $220$ times king distance. Existing positions exert a restoring force with coefficient .016 for ordinary settlement, .012 for spacing and Auto place, and .0003 during a live drag. Pin followers cap remembered displacement at 48 units per axis.
- A uniform grid narrows collision and repulsion candidates above 48 cards. The simulation repairs residual overlaps at settlement. Two fixed cards can overlap when the user puts them there.
- An ordinary edit wakes changed notes, their immediate neighbors and nearby cards. Changing pins can reassign every floating note. Motion in progress survives successive edits. Reduce Motion uses immediate settlement for ordinary updates.
- Dragging a card at least five screen pixels pins it. Press P on a focused card, use the corner pin dot, Alt-click or choose **Let float** to release a pin. **Auto place** computes a separate graph across the visible pins via `computeKingEdges`. Only visible pins nominate each other. Title disambiguation, contact ambiguity and tag frequency still use all active notes. This temporary graph cannot replace the full Space's index. Only explicit repositioning actions move fixed cards.

## Persistence and compatibility

| Data | Desktop | Browser preview |
| --- | --- | --- |
| Authored Markdown | Space directory, including legacy journals and individual documents | Browser storage scoped to the Space |
| Authored layout | `lattice-layout.json` alongside Markdown | `localStorage` key starting with `lattice-layout:` |
| Derived index | `semantic-cache-<hash>.json` in the app cache directory | IndexedDB `lattice-cache` / `semantic-cache`, legacy local storage reads, memory only without IndexedDB |

Back up both Markdown and layout. Layout version 1 preserves capture order, pin state and coordinates, timestamps, optional archive state and optional fingerprints and reservations for legacy scratchpad lines. [`layoutStore.ts`](../src/layoutStore.ts) bridges the frontend and [Tauri commands](../src-tauri/src/main.rs). Rebuilding the semantic cache does not rewrite Markdown or authored pins.

The derived cache retains file version 1 and records `modelRevision`, dimension 384 and per-note `contentHash`, optional `contextHash`, vector, optional automatic position and timestamp. The input hash has a recipe prefix (`3-`) and a 64-bit FNV-1a hash of normalized model text. App builds include the first 96 bits of a SHA-256 fingerprint over the actual model asset names and digests between those fields. This invalidates stale vectors when local weights or tokenizers change. Standalone engines without a build fingerprint use the specified model revision. Previous recipes are recomputed once to avoid trusting mixed models or browser-cached weights. A separate fingerprint of full source and any distinct reference prose catches changes to links or formatting beyond the model window. Unchanged inputs can retain their vectors.

The loader rejects malformed rows, wrong dimensions, nonfinite components and invalid norms. Finite automatic positions may survive model changes and explicit rebuilds. The optional `settledLayout` fingerprint records the settlement recipe, model revision, threshold, context setting, nomination cap, input hashes, capture order, node spacing, authored pins and any formerly active-only links suppressed due to the archive at the last measured settlement. It also includes a correction marker for links following a leading byte order mark. A note whose script cues require canonical composition gets a distinct context hash, even if the affected text falls after the embedding limit. An interrupted model change, unfinished settlement or external pin change can invalidate it. These fingerprints detect stale entries. They provide no cryptographic integrity guarantee.

Cache writes use a change counter and snapshots. The internal `snapshotCache()` shares immutable vector arrays while copying mutable entry fields. Callers that need to mutate or test an independent copy use `exportCache()`. Unchanged warm starts can skip a disk rewrite. Failed cache persistence leaves authored data accessible. [Cache updates](../src/cacheQueue.ts) are serialized by folder within a window. Only the latest pending complete snapshot is retained. The app gives a native cache read 1.8 seconds before rebuilding. A switch or close waits up to 750 ms for outstanding cache updates. These limits do not interrupt authored writes. Native writers can fail before staging if they cannot acquire a directory lock in two seconds. In browser preview the gate for cross-tab writes times out after four seconds.

## Verification and next experiments

Run the project tests with `npm test`. The [benchmark instructions](../benchmarks/semantic/README.md) describe separate local Chromium model runs. The default standalone engine in Node exercises the fallback. Controlled worker tests cover cancellation, delayed replies, malformed vectors, mixed revisions and exact warm restores.

Future evaluation should use newly judged examples before changing thresholds or model weights. Priorities include a compact multilingual candidate for translation, optional paragraph vectors for long documents and measured off-main-thread graph construction for large Spaces. Any replacement needs a distinct revision, offline assets, explicit size and memory measurements, and compatible fallback behavior.
