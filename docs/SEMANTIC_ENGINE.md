# Lattice Semantic Engine & Spatial Layout

This document describes the semantic scoring, 2D Settled Gravity physics, two-tier persistence, embedding model trade-offs, and post-MVP evolution path implemented in Lattice.

---

## 1. What Was Implemented (MVP Architecture)

### Module Map

| Module | Role & Key Symbols |
| --- | --- |
| [`src/engine/types.ts`](../src/engine/types.ts) | Core engine contracts and persistence schemas: `AtomicNote`, `SemanticEdge`, `TopicCluster`, `LinkReasonKind`, `LinkEvidence`, `Point`, `CardDimensions`, `NoteLayoutRecord`, `WorkspaceLayoutFile`, `CachedEmbeddingEntry`, `SemanticCacheFile`, `EmbeddingModelId`, `SemanticEngineConfig`, `SemanticGraphResult`, `SemanticEngine`. |
| [`src/engine/embedder.ts`](../src/engine/embedder.ts) | Text normalization (`prepareModelInput`), 64-bit FNV-1a hashing (`hashContent`), vector math (`l2Normalize`, `cosineSimilarity`, `EMBEDDING_DIMENSION = 384`), `MODEL_CALIBRATION_PROFILES`, the active zero-dependency `LocalHybridEmbedder` (`local-hybrid-v1`), and the optional `WebWorkerEmbedder` bridge with silent fallback. |
| [`src/engine/embeddingWorker.ts`](../src/engine/embeddingWorker.ts) | Air-gapped Web Worker wrapper around `@huggingface/transformers` (`allowRemoteModels = false`, `allowLocalModels = true`, `localModelPath = "/models/"`, `local_files_only: true`, `quantized: true`) with mean pooling and L2 normalization. |
| [`src/engine/contextScorer.ts`](../src/engine/contextScorer.ts) | Non-embedding relationship rules (`computeContextAttraction`, `isBareContactNote`, `isOutreachActionNote`, `ContextAttractionResult`): wikilinks, capture-order recipient pairing, shared proper/contact/domain references, and inverse-frequency `#tag` overlap. |
| [`src/engine/physics2d.ts`](../src/engine/physics2d.ts) | Settled Gravity 2D simulation (`seedPosition`, `SpaceSimulation`, `settleSpace2D`, `settleKingNodes2D`, `resolvePairwiseCollisions`, `PhysicsCardNode`, `PhysicsEdge`, `PhysicsOptions`, `KingAutoPlaceConfig`, `SPACE_PHYSICS_DEFAULTS`). |
| [`src/engine/semanticEngine.ts`](../src/engine/semanticEngine.ts) | `LatticeSemanticEngine` orchestrating incremental content-hashed embeddings, same-Space and king-to-king (`computeKingEdges`) edge nomination, unbounded connected-component `TopicCluster` emergence (`deriveClusterLabel`), and per-Space physics settlement. Retains `MockSemanticEngine`, `clusters`, and `samples` for legacy compatibility. |
| [`src/layoutStore.ts`](../src/layoutStore.ts) | Two-tier persistence helpers: `emptyLayout`, `loadLayout`, `saveLayout`, `ensureCaptureOrders`, `pinNote`, `pinNotesBatch`, `unpinNote`, `loadSemanticCache`, `saveSemanticCache`, `clearSemanticCache`. |
| [`src/SpaceMap.tsx`](../src/SpaceMap.tsx) | `SpaceMap` measures rendered `.glassnote` DOM dimensions (`offsetWidth / fullScale`, `offsetHeight / fullScale` with `fullScale = 2`), drives `SpaceSimulation` (immediate settle on mount or `prefers-reduced-motion: reduce`, `requestAnimationFrame` otherwise), handles pointer drag (`DRAG_THRESHOLD_PX = 5`) with `resolvePairwiseCollisions`, and supports unpinning via `.pin-dot` click or `Alt+Click`. |
| [`src/Paper.tsx`](../src/Paper.tsx) | Note reader/editor dialog accepting `isPinned` and `onUnpin` to expose the **Let float** button (`.unpin-note`) when inspecting a pinned note. |
| [`src/main.tsx`](../src/main.tsx) | Workspace composition root instantiating `LatticeSemanticEngine`, managing `layout` and semantic cache queues, wiring `handlePinNote`, `handleUnpinNote`, `handlePositionsSettled`, `handleRebuildCache` (**Rebuild semantic cache**), and displaying `Engine: {engineInfo.modelRevision}` in the options panel. |
| [`src-tauri/src/main.rs`](../src-tauri/src/main.rs) | Atomic `tempfile::NamedTempFile` Tauri commands for `lattice-layout.json` in the notes directory (`read_layout`, `write_layout`) and `semantic-cache-<hash>.json` in `app_cache_dir` (`read_semantic_cache`, `write_semantic_cache`, `clear_semantic_cache`). |

---

### Semantic search

`SpaceSearch` waits for a pause in typing or Enter, then calls `searchNotes` against the current Space’s indexed notes. The query uses the same normalization and local model as the index. Search ranks every note by raw cosine similarity without applying graph thresholds, context rules, or physics. Only note references and scores reach the results panel. The panel sends the highlighted note ID and available screen width to the canvas. A temporary camera centers the match without changing stored coordinates, physics, or filters. Closing search restores the original camera. The input and results belong to the open search session. When the user changes the query or closes search, stale responses are ignored. No query or query embedding is written to note files, layout, or cache.

### Scoring & Emergent Graph Rules

1. **Input Preparation & Content Hashing (`embedder.ts`)**:
   - `prepareModelInput` strips leading task checkbox prefixes (`- [ ] `, `- [x] `, `[ ] `, `[x] `) and list bullets, collapses whitespace, and caps text at `2048` characters. Dates and task status are intentionally omitted so unrelated errands do not cluster merely because they are tasks on the same day.
   - `hashContent` computes a deterministic 64-bit FNV-1a hex digest over UTF-8 bytes so formatting/filename edits that leave the model input unchanged reuse cached vectors.

2. **Text Attraction ($T_{ij}$)**:
   For L2-normalized vectors with cosine similarity $s_{ij} \in [-1, 1]$ and calibrated model threshold $t < 1$ (`MODEL_CALIBRATION_PROFILES`):
   $$T_{ij} = \max\left(0, \frac{s_{ij} - t}{1 - t}\right)$$
   Pairs at or below $t$ exert zero semantic pull, preventing weak background noise from collapsing an entire Space into one pile. Each Space loads its own graph, authored layout, and cache. Capture dates do not partition semantic scoring or Auto place.

3. **Context Attraction ($C_{ij}$, `contextScorer.ts`)**:
   `computeContextAttraction` evaluates four rule families and takes the highest-scoring evidence:
   - **Wikilinks (`wikilink`)**: Matches `[[target]]` or `[[target|alias]]` against note ID, cleaned text, or first-line prefix ($\ge 3$ chars). Scores `0.92` and sets `bypassTopK: true`.
   - **Capture-Order Recipient Pairing (`recipient-context`)**: Within one Space, pairs an outreach action note (`isOutreachActionNote`, e.g., *write coldmail*) with a bare contact note (`isBareContactNote`, containing an email, `@handle`, phone number, or street address plus $\le 3$ extra words).
     - *Recovery disqualification*: `DISQUALIFYING_ACCOUNT_RE` rejects notes mentioning `recovery`, `backup`, `login`, `password`, `reset`, `2fa`, `auth`, `username`, or `my email is`.
     - *Ambiguity & capture-order attenuation*:
       $$C_{\text{recipient}} = \frac{0.72}{\text{competingCount}} \times \text{orderFactor}$$
       where `competingCount` is the count of same-Space outreach notes, and `orderFactor` is `1.0` when the contact follows within `1..4` captures (`diff > 0 && diff <= 4`), `0.78` for `diff > 4`, `0.65` for `-4 <= diff < 0`, and `0.5` for `diff < -4`.
   - **Shared Specific References (`shared-reference`)**: Scores `0.65` when two notes share an exact email address, `@handle`, non-generic URL domain, multi-word capitalized entity, single capitalized proper noun (excluding `CAPITALIZED_STOPWORDS` and words capitalized only because they start both sentences), or 2–6 letter acronym (excluding `AM`, `PM`, `OK`).
   - **Inverse-Frequency Hashtags (`tag`)**: Same-Space shared `#tag` scores $\min(0.32, 0.45 / \max(2, \text{countInSpace}))$, giving rare tags modest pull while attenuating broad tags.

4. **Combined Attraction, Sparse Top-$k$, & Emergent Constellations**:
   - Pairwise attraction is $a_{ij} = \max(T_{ij}, C_{ij})$.
   - Each note ranks its same-Space candidates by `attraction` and nominates up to `maxNominationsPerNote` ($k = 3$ by default), deduplicated into undirected `SemanticEdge` records (`source < target`, keeping the higher similarity). An automatic link needs normalized attraction of at least 0.10 and both notes must nominate each other when attraction is below 0.22. At 0.22 or above, one nomination suffices. Explicit wikilinks always survive and do not consume a slot.
   - `TopicCluster`s emerge from BFS connected components of size $\ge 2$ on the sparse graph (`constellation-<minId>`), with no upper bound on cluster count or component size. Cluster colors hash deterministically from `CLUSTER_PALETTE`, and `deriveClusterLabel` prefers a `shared-reference` label or falls back to the highest-weighted-degree hub note.

---

### Settled Gravity 2D Physics

`physics2d.ts` and `SpaceMap.tsx` implement **Settled Gravity**:

- **Seeding (`seedPosition` / `LatticeSemanticEngine`)**: Pinned and previously placed notes keep their coordinates. Unplaced notes with placed neighbors seed near the attraction-weighted centroid of those neighbors; isolated unplaced notes scan open rings (or a golden-angle spiral) to avoid existing cards.
- **Directional Clearance ($b_{ij}$) & Preferred Spacing ($L_{ij}$)**: For axis-aligned cards of size $(w_i, h_i)$ and $(w_j, h_j)$ along unit vector $\hat{u}_{ij} = (u_x, u_y)$ with gap $g = 14$ (`DEFAULT_GAP`) and `DEFAULT_EXTRA_SPACE` $\ell = 38$:
  $$b_{ij} = \min\left(\frac{(w_i + w_j)/2 + g}{\max(|u_x|, 0.05)},\ \frac{(h_i + h_j)/2 + g}{\max(|u_y|, 0.05)}\right), \qquad L_{ij} = b_{ij} + \ell(0.15 + 3 e^{-4.5a_{ij}})$$
- **Pin attraction** uses the same calibrated text and context scores as the graph. Each Space keeps qualifying pairs (attraction at least 0.10 or an explicit link) in memory at full precision before graph pruning. This index leaves visible threads, clusters, search, and the embedding cache unchanged.
- Each floating card follows the single highest-scoring visible pin, including the card being dragged. Any positive score difference decides the winner. Equal scores favor the higher raw cosine similarity, then the lexicographically smaller note ID. Pin positions play no role in ranking. Only the winning pin attracts the note, with a target distance based on card size and similarity. Other pins provide clearance. Floating peers assigned to different pins cannot pull one another back toward the middle. Cards with no qualifying pin use ordinary springs.
- During a long move, the speed limit rises with the remaining distance and falls back to the ordinary limit within 120 units. Cards steer around intervening pins and receive a stronger overlap cushion near their destinations. For cards with pin attraction, each floating neighbor’s attractive force scales by 0.5 divided by the number of floating neighbors. Short-range repulsion remains at full strength.
- **Floating and Auto place springs** use a score-dependent gain and a bounded force. The force along the center line is
  $$F_{ij} = \kappa\frac{a_{ij}^2}{a_{ij}^2+0.22^2}\,R\tanh((d_{ij}-L_{ij})/R).$$
  Instant layout uses $R=220$ and $\kappa=0.14$. Animated motion uses $R=120$ and $\kappa=0.0045$. Auto place uses the same curve for pinned pairs with $\ell=48$ at default spacing and animated stiffness 0.0022.
- **Short-range repulsion** pushes unlinked cards apart according to clearance $c=\max(0,d_{ij}-b_{ij})$. Its strength falls as $\max(0,1-c/r)^2$ with default range $r=168$ for ordinary cards and $r=220$ for pairs of kings during Auto place.
- **Remembered positions** pull existing floating cards toward their saved positions with strength 0.012 for instant layout and 0.00012 for animated motion. For notes following pins, the remembered displacement is limited to 48 units per axis. New cards have no anchor.
- **Settling after changes**. Ordinary edits wake the edited notes, their semantic neighbors and nearby cards. Dragging, pinning, releasing, editing, or removing a pin recomputes the assignment for every visible floating note. All of them can move until the layout settles. Animated regrouping allows up to 1,080 simulation ticks as a safeguard against oscillation. Only explicit dragging or Auto place moves fixed cards.
- **Measured DOM AABB Collisions & Spawn Animation**: `SpaceMap` measures rendered `.glassnote` button dimensions (`offsetWidth / fullScale`, `offsetHeight / fullScale`), spawns newly created notes near the current view center (`spawnCenterRef` with a `34`-unit offset if occupied), and animates 1 physics tick per `requestAnimationFrame` with constellation threads visible (`settlingIds`) while docking. Initial Space loads and `prefers-reduced-motion: reduce` settle immediately with a final AABB overlap polish pass.
- **Viewport framing** uses the measured bounds of all visible notes. The camera pans freely in both axes. Dragging or zooming holds the chosen framing until **Fit all notes** restores automatic fitting.
- **Drag-to-Pin, Unpinning & King-Node Auto-Place**: Pointer movement beyond `DRAG_THRESHOLD_PX = 5` drags the card in plane coordinates while unpinned neighbors react via live space physics, calling `onPinNote` on release. Pinned cards display `.pin-dot` and can be unpinned via clicking `.pin-dot`, `Alt+Click` on the card, or **Let float** in `Paper.tsx`. Clicking **Auto place** runs `computeKingEdges` across the current Space’s pinned king notes and runs `SpaceSimulation` with `kingAutoPlace` (King-to-King springs, bounded territorial repulsion, and gentle centroid framing so unrelated Kings stop cleanly instead of drifting infinitely) before batch-saving the new pinned coordinates via `pinNotesBatch`.
- **Customizable Node & King Distance (`⌘,` Settings Menu)**: Users can tune `nodeDistance` (`0.5×–2.5×`, passed via `nodeDistanceScale` + `rebalanceSpacing`) and `kingDistance` (`0.5×–2.5×`, passed via `kingDistanceScale`) from the floating Settings popover (`lattice-physics-settings` in `localStorage`), smoothly expanding or contracting both floating neighborhoods and pinned King Node equilibriums in real time.

---

### Two-Tier Persistence

| Tier | Desktop (Tauri) Location | Browser Fallback | Contents & Recovery Guarantee |
| --- | --- | --- | --- |
| **Tier 1: Portable Authored Layout** | `lattice-layout.json` in the notes directory alongside `YYYY-MM-DD@<id>.md` | `localStorage` (`lattice-layout:<dir>`) | Version `1`, `nextCaptureOrder`, and per-note `{ id, date, x?, y?, pinned, captureOrder, createdAt, updatedAt }`. Written atomically via `tempfile::NamedTempFile`. Must survive backups and cache rebuilds. |
| **Tier 2: Rebuildable Semantic Cache** | `<app_cache_dir>/semantic-cache-<fnv1a_16hex>.json` | IndexedDB (`lattice-cache` / `semantic-cache`), falling back to `localStorage` | Version `1`, `modelRevision`, `dimension` (`384`), and per-note `{ contentHash, vector, autoPosition?, updatedAt }`. Safe to delete or clear via **Rebuild semantic cache** without losing manual pins or `captureOrder`. |

---

## 2. Embedding Model Selection, Accuracy & Calibration

### Active Neural Default (`Xenova/all-MiniLM-L6-v2`) & Fallback (`local-hybrid-v1`)

`src/main.tsx` initializes `LatticeSemanticEngine` with `modelId: "Xenova/all-MiniLM-L6-v2"` (`WebWorkerEmbedder` + `embeddingWorker.ts`), using bundled quantized ONNX weights in `public/models/Xenova/all-MiniLM-L6-v2/` and single-threaded local ONNX Runtime Web WASM assets in `public/ort/` (`allowRemoteModels = false`, `wasmPaths = "/ort/"`, `numThreads = 1`). Empirically calibrated on daily note pairs, `MODEL_CALIBRATION_PROFILES` sets `Xenova/all-MiniLM-L6-v2` threshold to `0.26` (vs `0.56` for `Xenova/bge-small-en-v1.5` and `0.34` for `local-hybrid-v1`).

When Web Workers or local ONNX assets are unavailable (e.g., headless Node unit tests in `tests/semanticEngine.test.ts`), `WebWorkerEmbedder` falls back silently to `LocalHybridEmbedder` (`local-hybrid-v1`), which constructs L2-normalized 384-D vectors from four weighted normalized subspaces (`wAnchor = 1.4`, `wUni = 1.0`, `wBi = 0.5`, `wChar = 0.7`):
1. Opaque email & `@handle` hashing (`addr:...`, `handle:...`) so domains like `.edu` or `gmail.com` do not emit false outreach or subword similarity.
2. Twelve orthogonal concept-anchor slices (stride 12 across 384 dimensions): `outreach`, `travel`, `shopping`, `engineering`, `spatial-memory`, `planning`, `personal`, `security`, `dining`, `fitness`, `finance`, and `ai-ml`.
3. Irregular + suffix-stemmed token unigrams and primary bigrams (`STOPWORDS`-filtered).
4. Signed character 3-gram and 4-gram projections for morphological robustness.

### Model & Runtime Trade-Offs

| Option | Dimensions & Threshold | Semantic Paraphrase Accuracy | Cold Start & Footprint | Offline WKWebView / macOS Considerations |
| --- | --- | --- | --- | --- |
| **`local-hybrid-v1`** *(MVP active)* | 384-D, $t = 0.34$ | High on domain-anchored terms & lexical/stem overlap; weaker on unseen synonyms outside the 8 concept anchors | ~0 ms, 0 MB extra assets | Zero external packages; runs synchronously in JS or Node tests without WASM or Worker setup. |
| **`Xenova/bge-small-en-v1.5`** *(ONNX target)* | 384-D, $t = 0.56$ | Strongest 384-D paraphrase & short-jot precision; supports symmetric comparison with no query prefix | ~1–3 s WASM worker init; ~33 MB quantized ONNX + tokenizer + ORT WASM | [`src-tauri/tauri.conf.json`](../src-tauri/tauri.conf.json) already allows `'wasm-unsafe-eval'` and `worker-src 'self' blob:`; requires local `/models/` assets and `@huggingface/transformers`. |
| **`Xenova/all-MiniLM-L6-v2`** *(Active neural default)* | 384-D, $t = 0.26$ | Strong general paraphrase clustering across open-domain daily notes; calibrated at `0.26` for short jots | ~0.8–2 s WASM worker init; ~23 MB quantized ONNX + `/ort/` WASM | Runs completely offline in `embeddingWorker.ts` (`numThreads = 1`) via bundled `/models/` and `/ort/`. |
| **`nomic-embed-text-v1.5`** *(future candidate)* | 768-D (or Matryoshka), prefix-dependent | Strong on long-document retrieval, but requires `clustering:` / task prefixes | ~130+ MB quantized; slower CPU WASM inference | Larger memory footprint and prefix sensitivity make it unnecessary for short daily jots unless multi-paragraph notes dominate. |
| **Native Rust `fastembed-rs` / `ort`** *(future native)* | 384-D (`BGESmallENV15` / `AllMiniLML6V2`) | Identical model math to ONNX weights, with native CoreML / Accelerate execution | Fast native init; adds ~15–30 MB+ Rust/ORT runtime & weights to `.app` | Bypasses WKWebView WASM memory limits and accelerates full-vault cache rebuilds via a Tauri `embed_texts` command. |

### Switching to `Xenova/bge-small-en-v1.5`

1. Download the quantized ONNX model and tokenizer assets into `public/models/Xenova/bge-small-en-v1.5/`:
   ```sh
   node scripts/download-model.mjs --model Xenova/bge-small-en-v1.5
   ```
2. Install `@huggingface/transformers` so the Web Worker's dynamic import resolves locally:
   ```sh
   npm install @huggingface/transformers
   ```
   Verify Vite copies both `public/models/Xenova/bge-small-en-v1.5/` and the local ONNX Runtime WASM files into `dist/` so `allowRemoteModels = false` in [`src/engine/embeddingWorker.ts`](../src/engine/embeddingWorker.ts) succeeds completely offline.
3. Flip `modelId` in [`src/main.tsx`](../src/main.tsx#L29-L34) from `"local-hybrid-v1"` to `"Xenova/bge-small-en-v1.5"`.
4. Build and launch (`npm run build` / `npm run tauri build`). The options panel footer will report `Engine: Xenova/bge-small-en-v1.5` once the worker initializes; if assets or the package are missing, `WebWorkerEmbedder` falls back cleanly to `local-hybrid-v1`.

---

## 3. What Needs to Be Done Next (Post-MVP Checklist)

- [ ] **Run the 10-morning calibration benchmark**: Collect ~10 representative mornings (shorthand, paragraphs, bare addresses, mixed task lists), annotate up to 3 useful neighbors per jot (allowing empty), and compare `Xenova/bge-small-en-v1.5`, `Xenova/all-MiniLM-L6-v2`, and `local-hybrid-v1` on precision/recall of useful links, unwanted links per jot, and isolated-jot false-link rate, plus context-rule ablation on recovery emails and competing outreach tasks.
- [ ] **Bundle offline ONNX assets & wire progressive UI upgrade**: Package `public/models/Xenova/bge-small-en-v1.5/` and local ORT WASM binaries into the Tauri `.app` bundle, test cold start in WKWebView with networking disabled, and add an async upgrade callback in [`src/main.tsx`](../src/main.tsx) so notes render immediately from cache/`local-hybrid-v1` and smoothly re-settle once `WebWorkerEmbedder` finishes initializing.
- [ ] **Surface `LinkEvidence` in the UI**: Display `edge.evidence.label`, `kind`, `rawCosine`, `textScore`, and `contextScore` when hovering or inspecting a constellation thread in [`src/SpaceMap.tsx`](../src/SpaceMap.tsx).
- [ ] **Add user preferences for engine & gravity controls**: Expose UI controls for embedding model selection and similarity threshold tuning in the options panel.
- [ ] **Run incremental replay & Reduce Motion QA**: Replay a full morning in capture order, verify drag-pin persistence across app restart and **Rebuild semantic cache**, and audit untouched-card displacement bounds.

---

## 4. Evolution Roadmap

1. **Native Rust Inference (`fastembed-rs` + `ort` CoreML / Accelerate)**:
   If WKWebView WASM memory ceilings or cold-start latency become noticeable on older Macs or large vaults, expose a Tauri command `embed_texts(texts: Vec<String>)` backed by `fastembed` (`EmbeddingModel::BGESmallENV15`) in [`src-tauri/src/main.rs`](../src-tauri/src/main.rs). `LatticeSemanticEngine` can route `embedBatch` through `invoke("embed_texts")` when `isTauri()` is true while preserving `WebWorkerEmbedder` / `LocalHybridEmbedder` for browser previews.

2. **Block-Level / Bullet-Level Embeddings**:
   As notes grow beyond single-sentence jots into multi-paragraph Markdown documents (or a future CodeMirror 6 continuous daily stream), compute sub-note embeddings per block/bullet while keeping one visual card per saved note so individual list items can ground cross-card links without being diluted by long surrounding prose.

3. **Frozen & Versioned Vault Mean-Centering**:
   If benchmark mornings exhibit embedding anisotropy (hubness where unrelated notes cluster around high-cosine directions), evaluate mean-centering $v' = (v - \mu) / \lVert v - \mu \rVert$ ($v \ne \mu$). Freeze $\mu$ per cache version (`modelRevision` + centering epoch) rather than shifting it on every save so similarities among untouched notes stay stable.
