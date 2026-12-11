import { estimateCardDimensions } from "../cards.ts";
import { computeContextAttraction } from "./contextScorer.ts";
import {
  cosineSimilarity,
  EMBEDDING_DIMENSION,
  hashContent,
  LocalHybridEmbedder,
  MODEL_CALIBRATION_PROFILES,
  prepareModelInput,
  WebWorkerEmbedder,
} from "./embedder.ts";
import { settleDay2D, type PhysicsCardNode } from "./physics2d.ts";
import type {
  AtomicNote,
  CachedEmbeddingEntry,
  LinkEvidence,
  PhysicsSpacingSettings,
  Point,
  SemanticCacheFile,
  SemanticEdge,
  SemanticEngine,
  SemanticEngineConfig,
  SemanticGraphResult,
  TopicCluster,
  WorkspaceLayoutFile,
} from "./types.ts";

export * from "./types.ts";

const CLUSTER_PALETTE = [
  "#b391fc",
  "#77b8f7",
  "#e6b573",
  "#79c6ac",
  "#f08cae",
  "#8fd694",
  "#f2a679",
  "#7dc8d6",
];

const LABEL_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "by",
  "from",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "it",
  "this",
  "that",
  "and",
  "or",
  "but",
  "my",
  "your",
  "our",
  "near",
  "about",
  "up",
  "out",
  "take",
  "keep",
  "make",
  "try",
]);

function hash32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function deriveClusterLabel(
  memberNotes: AtomicNote[],
  componentEdges: SemanticEdge[],
): string {
  // Prefer a shared-reference label if one exists among the cluster's edges
  for (const edge of componentEdges) {
    if (edge.evidence?.kind === "shared-reference") {
      const ref = edge.evidence.label.replace(/^Shared reference:\s*/i, "").trim();
      if (ref) return ref;
    }
  }

  // Otherwise choose the highest-degree note's short summary or top shared word
  const degree = new Map<string, number>();
  for (const e of componentEdges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + e.similarity);
    degree.set(e.target, (degree.get(e.target) ?? 0) + e.similarity);
  }

  const sorted = [...memberNotes].sort((a, b) => {
    const diff = (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0);
    if (Math.abs(diff) > 1e-6) return diff;
    return a.id.localeCompare(b.id);
  });

  const hubText = (sorted[0]?.text ?? "").trim();
  const words = hubText
    .replace(/[#[\]]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const meaningful = words.filter(
    (w) => !LABEL_STOPWORDS.has(w.toLowerCase()),
  );
  const chosen = (meaningful.length >= 2 ? meaningful : words).slice(0, 3);
  if (chosen.length === 0) return "Constellation";
  const label = chosen.join(" ");
  return label.length <= 28 ? label : label.slice(0, 27).trimEnd() + "…";
}

function seedSpiralPosition(index: number): { x: number; y: number } {
  const radius = 110 + 48 * Math.sqrt(index + 1);
  const angle = index * 2.399963229728653;
  return {
    x: Math.round(radius * Math.cos(angle) * 100) / 100,
    y: Math.round(radius * Math.sin(angle) * 100) / 100,
  };
}

const DEFAULT_CONFIG: SemanticEngineConfig = {
  modelId: "local-hybrid-v1",
  maxNominationsPerNote: 3,
  enableContextRules: true,
  enableCrossDayLinks: false,
};

/**
 * Real incremental semantic embedding, context scoring, sparse nomination,
 * emergent constellation clustering, and 2D physics settlement engine.
 */
export class LatticeSemanticEngine implements SemanticEngine {
  private readonly config: SemanticEngineConfig;
  private readonly localEmbedder: LocalHybridEmbedder;
  private readonly workerEmbedder: WebWorkerEmbedder | null;
  private cache = new Map<string, CachedEmbeddingEntry>();
  private cacheModelRevision: string;
  private pendingInitialCache: SemanticCacheFile | null = null;
  private pendingCount = 0;
  private spacing: PhysicsSpacingSettings = {
    nodeDistance: 1,
    kingDistance: 1,
  };

  constructor(
    config: Partial<SemanticEngineConfig> = {},
    initialCache: SemanticCacheFile | null = null,
  ) {
    this.config = {
      ...DEFAULT_CONFIG,
      ...config,
    };
    this.localEmbedder = new LocalHybridEmbedder();
    this.workerEmbedder =
      this.config.modelId !== "local-hybrid-v1"
        ? new WebWorkerEmbedder(this.config.modelId, this.localEmbedder)
        : null;
    this.cacheModelRevision = this.getActiveModelRevision();

    if (initialCache) {
      this.loadCache(initialCache);
    }
  }

  private getActiveModelRevision(): string {
    return this.workerEmbedder
      ? this.workerEmbedder.activeModelRevision
      : this.localEmbedder.modelRevision;
  }

  private getBackend(): "transformers-wasm" | "local-hybrid" {
    return this.workerEmbedder
      ? this.workerEmbedder.backend
      : this.localEmbedder.backend;
  }

  private getThreshold(): number {
    if (typeof this.config.similarityThreshold === "number") {
      return this.config.similarityThreshold;
    }
    const activeRev = this.getActiveModelRevision() as keyof typeof MODEL_CALIBRATION_PROFILES;
    return (
      MODEL_CALIBRATION_PROFILES[activeRev]?.threshold ??
      MODEL_CALIBRATION_PROFILES["local-hybrid-v1"].threshold
    );
  }

  loadCache(cache: SemanticCacheFile | null): void {
    this.cache.clear();
    if (!cache || cache.version !== 1 || cache.dimension !== EMBEDDING_DIMENSION) {
      this.pendingInitialCache = null;
      return;
    }

    const activeRev = this.getActiveModelRevision();
    if (cache.modelRevision !== activeRev) {
      // If worker initialization has not run yet, retain as pending in case
      // the requested ONNX model matches after startup (or falls back).
      this.pendingInitialCache = cache;
      return;
    }

    this.pendingInitialCache = null;
    this.cacheModelRevision = activeRev;
    for (const [id, entry] of Object.entries(cache.entries)) {
      if (
        entry &&
        typeof entry.contentHash === "string" &&
        Array.isArray(entry.vector) &&
        entry.vector.length === EMBEDDING_DIMENSION
      ) {
        this.cache.set(id, {
          contentHash: entry.contentHash,
          vector: entry.vector.slice(),
          autoPosition: entry.autoPosition
            ? { ...entry.autoPosition }
            : undefined,
          updatedAt: entry.updatedAt ?? Date.now(),
        });
      }
    }
  }

  exportCache(): SemanticCacheFile {
    const entries: Record<string, CachedEmbeddingEntry> = {};
    for (const [id, entry] of this.cache.entries()) {
      entries[id] = {
        contentHash: entry.contentHash,
        vector: entry.vector.slice(),
        autoPosition: entry.autoPosition ? { ...entry.autoPosition } : undefined,
        updatedAt: entry.updatedAt,
      };
    }
    return {
      version: 1,
      modelRevision: this.getActiveModelRevision(),
      dimension: EMBEDDING_DIMENSION,
      entries,
    };
  }

  getStatus(): {
    modelRevision: string;
    backend: "transformers-wasm" | "local-hybrid";
    pendingCount: number;
  } {
    return {
      modelRevision: this.getActiveModelRevision(),
      backend: this.getBackend(),
      pendingCount:
        this.pendingCount + (this.workerEmbedder?.pendingCount ?? 0),
    };
  }

  private async ensureEmbedderReady(): Promise<void> {
    if (this.workerEmbedder) {
      await this.workerEmbedder.ensureInitialized();
    }
    const activeRev = this.getActiveModelRevision();
    if (this.cacheModelRevision !== activeRev) {
      this.cache.clear();
      this.cacheModelRevision = activeRev;
    }
    if (
      this.pendingInitialCache &&
      this.pendingInitialCache.modelRevision === activeRev
    ) {
      const pending = this.pendingInitialCache;
      this.pendingInitialCache = null;
      this.loadCache(pending);
    }
  }

  private async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    if (this.workerEmbedder) {
      return this.workerEmbedder.embedBatch(texts);
    }
    return this.localEmbedder.embedBatch(texts);
  }

  async processNotes(
    notes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
  ): Promise<SemanticGraphResult> {
    return this.processWithOptions(notes, layout);
  }

  async onNoteAdded(
    note: AtomicNote,
    existingNotes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
  ): Promise<{
    node: AtomicNote;
    newEdges: SemanticEdge[];
    clusters: TopicCluster[];
  }> {
    const merged = existingNotes.some((n) => n.id === note.id)
      ? existingNotes.map((n) => (n.id === note.id ? note : n))
      : [...existingNotes, note];

    const activeIds = new Set<string>([note.id]);
    const result = await this.processWithOptions(merged, layout, activeIds);
    const settledNode =
      result.nodes.find((n) => n.id === note.id) ?? { ...note };
    const newEdges = result.edges.filter(
      (e) => e.source === note.id || e.target === note.id,
    );
    return {
      node: settledNode,
      newEdges,
      clusters: result.clusters,
    };
  }

  setCrossDayLinks(enabled: boolean): void {
    this.config.enableCrossDayLinks = enabled;
  }

  setSpacing(next: Partial<PhysicsSpacingSettings>): void {
    if (typeof next.nodeDistance === "number" && Number.isFinite(next.nodeDistance)) {
      this.spacing.nodeDistance = Math.min(3, Math.max(0.4, next.nodeDistance));
    }
    if (typeof next.kingDistance === "number" && Number.isFinite(next.kingDistance)) {
      this.spacing.kingDistance = Math.min(3, Math.max(0.4, next.kingDistance));
    }
  }

  updateAutoPositions(positions: Record<string, { x: number; y: number }>): void {
    for (const [id, pos] of Object.entries(positions)) {
      const entry = this.cache.get(id);
      if (entry) {
        entry.autoPosition = {
          x: pos.x,
          y: pos.y,
          z: entry.autoPosition?.z ?? 0,
        };
      }
    }
  }

  private scoreGroupIntoEdges(
    groupNotes: AtomicNote[],
    threshold: number,
    upsertEdge: (
      idA: string,
      idB: string,
      similarity: number,
      rawCosine: number,
      evidence: LinkEvidence,
    ) => void,
  ): void {
    const n = groupNotes.length;
    if (n < 2) return;

    type Candidate = {
      otherId: string;
      attraction: number;
      rawCosine: number;
      evidence: LinkEvidence;
      bypassTopK: boolean;
    };
    const candidatesByIdx: Candidate[][] = Array.from({ length: n }, () => []);

    for (let i = 0; i < n; i++) {
      const noteI = groupNotes[i];
      const vecI = this.cache.get(noteI.id)!.vector;
      for (let j = i + 1; j < n; j++) {
        const noteJ = groupNotes[j];
        const vecJ = this.cache.get(noteJ.id)!.vector;

        const rawCosine = cosineSimilarity(vecI, vecJ);
        const textScore =
          threshold < 1 && rawCosine > threshold
            ? Math.max(0, (rawCosine - threshold) / (1 - threshold))
            : 0;

        const ctx = this.config.enableContextRules
          ? computeContextAttraction(noteI, noteJ, groupNotes)
          : { score: 0 };
        const contextScore = ctx.score;
        const attraction = Math.max(textScore, contextScore);
        const bypassTopK = Boolean(ctx.bypassTopK);

        if (attraction <= 0 && !bypassTopK) continue;

        const evidence: LinkEvidence =
          (bypassTopK || contextScore > textScore) && ctx.evidence
            ? {
                ...ctx.evidence,
                rawCosine: Math.round(rawCosine * 10000) / 10000,
                textScore: Math.round(textScore * 10000) / 10000,
                contextScore: Math.round(contextScore * 10000) / 10000,
              }
            : {
                kind: "embedding",
                label: "Semantic similarity",
                rawCosine: Math.round(rawCosine * 10000) / 10000,
                textScore: Math.round(textScore * 10000) / 10000,
                contextScore: Math.round(contextScore * 10000) / 10000,
              };

        candidatesByIdx[i].push({
          otherId: noteJ.id,
          attraction,
          rawCosine,
          evidence,
          bypassTopK,
        });
        candidatesByIdx[j].push({
          otherId: noteI.id,
          attraction,
          rawCosine,
          evidence,
          bypassTopK,
        });
      }
    }

    const cap = Math.max(0, this.config.maxNominationsPerNote);
    for (let i = 0; i < n; i++) {
      const selfId = groupNotes[i].id;
      const list = candidatesByIdx[i].sort((a, b) => {
        if (b.attraction !== a.attraction) return b.attraction - a.attraction;
        return a.otherId.localeCompare(b.otherId);
      });

      let nominated = 0;
      for (const c of list) {
        if (c.bypassTopK) {
          upsertEdge(selfId, c.otherId, c.attraction, c.rawCosine, c.evidence);
          continue;
        }
        if (nominated < cap && c.attraction > 0) {
          upsertEdge(selfId, c.otherId, c.attraction, c.rawCosine, c.evidence);
          nominated++;
        }
      }
    }
  }

  async computeKingEdges(kingNotes: AtomicNote[]): Promise<SemanticEdge[]> {
    if (kingNotes.length < 2) return [];
    await this.ensureEmbedderReady();

    // Ensure every king note has a cached vector without clearing unrelated entries.
    const missing: { id: string; text: string; hash: string }[] = [];
    for (const note of kingNotes) {
      const text = prepareModelInput(note);
      const hash = hashContent(text);
      const cached = this.cache.get(note.id);
      if (
        !cached ||
        cached.contentHash !== hash ||
        cached.vector.length !== EMBEDDING_DIMENSION
      ) {
        missing.push({ id: note.id, text, hash });
      }
    }
    if (missing.length > 0) {
      this.pendingCount += missing.length;
      try {
        const vectors = await this.embedBatch(missing.map((m) => m.text));
        const now = Date.now();
        for (let i = 0; i < missing.length; i++) {
          const item = missing[i];
          const prev = this.cache.get(item.id);
          this.cache.set(item.id, {
            contentHash: item.hash,
            vector: vectors[i],
            autoPosition: prev?.autoPosition,
            updatedAt: now,
          });
        }
      } finally {
        this.pendingCount = Math.max(0, this.pendingCount - missing.length);
      }
    }

    const edgesMap = new Map<string, SemanticEdge>();
    this.scoreGroupIntoEdges(
      kingNotes,
      this.getThreshold(),
      (idA, idB, similarity, rawCosine, evidence) => {
        const [source, target] = idA < idB ? [idA, idB] : [idB, idA];
        const key = `${source}::${target}`;
        const existing = edgesMap.get(key);
        if (!existing || similarity > existing.similarity) {
          edgesMap.set(key, {
            source,
            target,
            similarity: Math.round(similarity * 10000) / 10000,
            rawCosine: Math.round(rawCosine * 10000) / 10000,
            evidence,
          });
        }
      },
    );

    return [...edgesMap.values()].sort((a, b) => {
      const s = a.source.localeCompare(b.source);
      return s !== 0 ? s : a.target.localeCompare(b.target);
    });
  }

  async rebuildCache(
    notes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
  ): Promise<SemanticGraphResult> {
    this.cache.clear();
    this.pendingInitialCache = null;
    return this.processWithOptions(notes, layout);
  }

  private async processWithOptions(
    notes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
    activeIdsHint?: Set<string>,
  ): Promise<SemanticGraphResult> {
    await this.ensureEmbedderReady();

    // 1. Incremental embeddings by content hash
    const inputs = new Map<string, { text: string; hash: string }>();
    const missingIds: string[] = [];
    const missingTexts: string[] = [];
    const noteIdSet = new Set<string>();

    for (const note of notes) {
      noteIdSet.add(note.id);
      const text = prepareModelInput(note);
      const hash = hashContent(text);
      inputs.set(note.id, { text, hash });
      const cached = this.cache.get(note.id);
      if (
        !cached ||
        cached.contentHash !== hash ||
        cached.vector.length !== EMBEDDING_DIMENSION
      ) {
        missingIds.push(note.id);
        missingTexts.push(text);
      }
    }

    // Reconcile deleted note IDs
    for (const cachedId of [...this.cache.keys()]) {
      if (!noteIdSet.has(cachedId)) {
        this.cache.delete(cachedId);
      }
    }

    if (missingTexts.length > 0) {
      this.pendingCount += missingTexts.length;
      try {
        const vectors = await this.embedBatch(missingTexts);
        const now = Date.now();
        for (let i = 0; i < missingIds.length; i++) {
          const id = missingIds[i];
          const prev = this.cache.get(id);
          const hash = inputs.get(id)!.hash;
          this.cache.set(id, {
            contentHash: hash,
            vector: vectors[i],
            autoPosition: prev?.autoPosition,
            updatedAt: now,
          });
        }
      } finally {
        this.pendingCount = Math.max(0, this.pendingCount - missingTexts.length);
      }
    }

    // Enrich notes with layout captureOrder / pinned metadata
    const workingNotes: AtomicNote[] = notes.map((note) => {
      const rec = layout?.notes[note.id];
      return {
        ...note,
        captureOrder: note.captureOrder ?? rec?.captureOrder,
        pinned: Boolean(rec?.pinned ?? note.pinned),
        embeddingPending: false,
      };
    });

    // 2. Group notes by day
    const notesByDay = new Map<string, AtomicNote[]>();
    for (const note of workingNotes) {
      const list = notesByDay.get(note.date);
      if (list) list.push(note);
      else notesByDay.set(note.date, [note]);
    }

    const threshold = this.getThreshold();
    const edgesMap = new Map<string, SemanticEdge>();

    const upsertEdge = (
      idA: string,
      idB: string,
      similarity: number,
      rawCosine: number,
      evidence: LinkEvidence,
    ) => {
      const [source, target] = idA < idB ? [idA, idB] : [idB, idA];
      const key = `${source}::${target}`;
      const existing = edgesMap.get(key);
      if (!existing || similarity > existing.similarity) {
        edgesMap.set(key, {
          source,
          target,
          similarity: Math.round(similarity * 10000) / 10000,
          rawCosine: Math.round(rawCosine * 10000) / 10000,
          evidence,
        });
      }
    };

    // 3. Intra-day scoring & sparse top-k nomination
    for (const [, dayNotes] of notesByDay) {
      this.scoreGroupIntoEdges(dayNotes, threshold, upsertEdge);
    }

    // 4. Optional cross-day links (e.g., 3D multi-day view)
    if (this.config.enableCrossDayLinks && workingNotes.length >= 2) {
      const crossThreshold = Math.min(0.88, threshold + 0.14);
      const crossCap = 2;

      for (let i = 0; i < workingNotes.length; i++) {
        const noteI = workingNotes[i];
        const vecI = this.cache.get(noteI.id)!.vector;
        const crossCandidates: {
          otherId: string;
          attraction: number;
          rawCosine: number;
          evidence: LinkEvidence;
          bypassTopK: boolean;
        }[] = [];

        for (let j = 0; j < workingNotes.length; j++) {
          if (i === j) continue;
          const noteJ = workingNotes[j];
          if (noteJ.date === noteI.date) continue;

          const vecJ = this.cache.get(noteJ.id)!.vector;
          const rawCosine = cosineSimilarity(vecI, vecJ);
          const crossText =
            crossThreshold < 1 && rawCosine > crossThreshold
              ? Math.max(0, (rawCosine - crossThreshold) / (1 - crossThreshold))
              : 0;

          const ctx = this.config.enableContextRules
            ? computeContextAttraction(noteI, noteJ, [])
            : { score: 0 };
          const attraction = Math.max(crossText, ctx.score);
          const bypassTopK = Boolean(ctx.bypassTopK);

          if (attraction <= 0 && !bypassTopK) continue;

          const evidence: LinkEvidence =
            (bypassTopK || ctx.score > crossText) && ctx.evidence
              ? {
                  ...ctx.evidence,
                  rawCosine: Math.round(rawCosine * 10000) / 10000,
                  textScore: Math.round(crossText * 10000) / 10000,
                  contextScore: Math.round(ctx.score * 10000) / 10000,
                }
              : {
                  kind: "embedding",
                  label: "Cross-day semantic link",
                  rawCosine: Math.round(rawCosine * 10000) / 10000,
                  textScore: Math.round(crossText * 10000) / 10000,
                  contextScore: Math.round(ctx.score * 10000) / 10000,
                };

          crossCandidates.push({
            otherId: noteJ.id,
            attraction,
            rawCosine,
            evidence,
            bypassTopK,
          });
        }

        crossCandidates.sort((a, b) => {
          if (b.attraction !== a.attraction) return b.attraction - a.attraction;
          return a.otherId.localeCompare(b.otherId);
        });

        let nominated = 0;
        for (const c of crossCandidates) {
          if (c.bypassTopK) {
            upsertEdge(noteI.id, c.otherId, c.attraction, c.rawCosine, c.evidence);
            continue;
          }
          if (nominated < crossCap && c.attraction > 0) {
            upsertEdge(noteI.id, c.otherId, c.attraction, c.rawCosine, c.evidence);
            nominated++;
          }
        }
      }
    }

    const edges = [...edgesMap.values()].sort((a, b) => {
      const s = a.source.localeCompare(b.source);
      return s !== 0 ? s : a.target.localeCompare(b.target);
    });

    // 5. Connected components -> emergent TopicClusters (size >= 2)
    const adj = new Map<string, string[]>();
    for (const note of workingNotes) {
      adj.set(note.id, []);
    }
    for (const edge of edges) {
      adj.get(edge.source)?.push(edge.target);
      adj.get(edge.target)?.push(edge.source);
    }

    const visited = new Set<string>();
    const components: string[][] = [];
    const sortedIds = workingNotes.map((n) => n.id).sort();

    for (const startId of sortedIds) {
      if (visited.has(startId)) continue;
      const queue = [startId];
      visited.add(startId);
      const comp: string[] = [];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        comp.push(cur);
        for (const nxt of adj.get(cur) ?? []) {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
      comp.sort();
      components.push(comp);
    }

    const clusterIdByNote = new Map<string, string | undefined>();
    const componentMeta: {
      id: string;
      color: string;
      memberIds: string[];
    }[] = [];

    for (const comp of components) {
      if (comp.length < 2) {
        clusterIdByNote.set(comp[0], undefined);
        continue;
      }
      const clusterId = `constellation-${comp[0]}`;
      const color =
        CLUSTER_PALETTE[hash32(clusterId) % CLUSTER_PALETTE.length];
      for (const id of comp) {
        clusterIdByNote.set(id, clusterId);
      }
      componentMeta.push({ id: clusterId, color, memberIds: comp });
    }

    // 6. 2D physics settlement per day
    const noteMap = new Map<string, AtomicNote>(
      workingNotes.map((n) => [n.id, n]),
    );
    const settledPositions = new Map<string, Point>();

    for (const [, dayNotes] of notesByDay) {
      const dayIds = new Set(dayNotes.map((n) => n.id));
      const dayEdges = edges
        .filter((e) => dayIds.has(e.source) && dayIds.has(e.target))
        .map((e) => ({
          source: e.source,
          target: e.target,
          similarity: e.similarity,
        }));

      // First determine known coordinates (pinned / layout / cached / input position)
      const knownCoords = new Map<string, { x: number; y: number }>();
      for (const note of dayNotes) {
        const rec = layout?.notes[note.id];
        const cached = this.cache.get(note.id);
        const isPinned = Boolean(rec?.pinned ?? note.pinned);
        if (isPinned) {
          const x = rec?.x ?? note.position?.x ?? cached?.autoPosition?.x ?? 0;
          const y = rec?.y ?? note.position?.y ?? cached?.autoPosition?.y ?? 0;
          knownCoords.set(note.id, { x, y });
        } else if (typeof rec?.x === "number" && typeof rec?.y === "number") {
          knownCoords.set(note.id, { x: rec.x, y: rec.y });
        } else if (cached?.autoPosition) {
          knownCoords.set(note.id, {
            x: cached.autoPosition.x,
            y: cached.autoPosition.y,
          });
        } else if (note.position) {
          knownCoords.set(note.id, { x: note.position.x, y: note.position.y });
        }
      }

      // Seed new notes near attraction-weighted centroid of placed neighbors, or open space
      let spiralIdx = 0;
      const physicsNodes: PhysicsCardNode[] = dayNotes.map((note) => {
        const rec = layout?.notes[note.id];
        const cached = this.cache.get(note.id);
        const isPinned = Boolean(rec?.pinned ?? note.pinned);
        const dims = estimateCardDimensions(note.previewText || note.text);

        const known = knownCoords.get(note.id);
        if (known) {
          return {
            id: note.id,
            x: known.x,
            y: known.y,
            width: dims.width,
            height: dims.height,
            pinned: isPinned,
            hasSavedPosition: true,
            isNew: false,
            savedX: known.x,
            savedY: known.y,
          };
        }

        let sumW = 0;
        let sumX = 0;
        let sumY = 0;
        for (const edge of dayEdges) {
          const neighborId =
            edge.source === note.id
              ? edge.target
              : edge.target === note.id
                ? edge.source
                : null;
          if (!neighborId) continue;
          const nPos = knownCoords.get(neighborId);
          if (!nPos) continue;
          const w = Math.max(0.05, edge.similarity);
          sumW += w;
          sumX += nPos.x * w;
          sumY += nPos.y * w;
        }

        let seedX: number;
        let seedY: number;
        if (sumW > 0) {
          const jitterAngle = ((hash32(note.id) % 360) * Math.PI) / 180;
          seedX = sumX / sumW + Math.cos(jitterAngle) * 18;
          seedY = sumY / sumW + Math.sin(jitterAngle) * 18;
        } else {
          const open = seedSpiralPosition(spiralIdx++);
          seedX = open.x;
          seedY = open.y;
        }

        return {
          id: note.id,
          x: seedX,
          y: seedY,
          width: dims.width,
          height: dims.height,
          pinned: false,
          hasSavedPosition: false,
          isNew: true,
        };
      });

      const dayActiveIds = activeIdsHint
        ? new Set(
            [...activeIdsHint].filter((id) => dayIds.has(id)),
          )
        : undefined;

      const settled = settleDay2D(physicsNodes, dayEdges, {
        nodeDistanceScale: this.spacing.nodeDistance,
        ...(dayActiveIds && dayActiveIds.size > 0
          ? { activeIds: dayActiveIds }
          : {}),
      });

      for (const node of settled) {
        const orig = noteMap.get(node.id)!;
        const rec = layout?.notes[node.id];
        const isPinned = Boolean(rec?.pinned ?? orig.pinned);
        const z =
          rec?.z ??
          orig.position?.z ??
          (((hash32(node.id) % 7) - 3) * 6);

        const finalX = isPinned
          ? (rec?.x ?? orig.position?.x ?? node.x)
          : node.x;
        const finalY = isPinned
          ? (rec?.y ?? orig.position?.y ?? node.y)
          : node.y;

        const point: Point = { x: finalX, y: finalY, z };
        settledPositions.set(node.id, point);

        if (!isPinned) {
          const cached = this.cache.get(node.id);
          if (cached) {
            cached.autoPosition = { ...point };
          }
        }
      }
    }

    const finalNodes: AtomicNote[] = workingNotes.map((note) => ({
      ...note,
      clusterId: clusterIdByNote.get(note.id),
      position: settledPositions.get(note.id) ?? note.position ?? {
        x: 0,
        y: 0,
        z: 0,
      },
    }));

    const finalNodeById = new Map(finalNodes.map((n) => [n.id, n]));

    // 7. Compute TopicCluster centroids and labels
    const clustersResult: TopicCluster[] = componentMeta.map((meta) => {
      const members = meta.memberIds
        .map((id) => finalNodeById.get(id)!)
        .filter(Boolean);
      const memberSet = new Set(meta.memberIds);
      const compEdges = edges.filter(
        (e) => memberSet.has(e.source) && memberSet.has(e.target),
      );

      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const m of members) {
        cx += m.position?.x ?? 0;
        cy += m.position?.y ?? 0;
        cz += m.position?.z ?? 0;
      }
      const count = Math.max(1, members.length);

      return {
        id: meta.id,
        label: deriveClusterLabel(members, compEdges),
        color: meta.color,
        centroid: {
          x: Math.round((cx / count) * 100) / 100,
          y: Math.round((cy / count) * 100) / 100,
          z: Math.round((cz / count) * 100) / 100,
        },
        size: members.length,
      };
    });

    return {
      nodes: finalNodes,
      edges,
      clusters: clustersResult,
      modelRevision: this.getActiveModelRevision(),
      backend: this.getBackend(),
    };
  }
}

// ---------------------------------------------------------------------------
// Legacy compatibility exports for src/storage.ts and existing demo callers
// ---------------------------------------------------------------------------

export const clusters: TopicCluster[] = [
  ["research", "Research ideas", "#b391fc", -105, 86],
  ["engineering", "Engineering", "#77b8f7", 115, 37],
  ["daily", "Daily tasks", "#e6b573", -123, -88],
  ["personal", "Personal", "#79c6ac", 93, -124],
].map(([id, label, color, x, y]) => ({
  id: String(id),
  label: String(label),
  color: String(color),
  centroid: { x: Number(x), y: Number(y), z: 0 },
}));

export const samples = [
  [
    "Explore spatial memory",
    "Notes as constellations",
    "Associative thinking",
    "Read about cognitive maps",
    "Sketch a research question",
    "Collect interface references",
    "Revisit the garden metaphor",
    "Patterns in daily writing",
    "Memory and place",
  ],
  [
    "Prototype the map view",
    "Tune node rendering",
    "Local-first architecture",
    "Review the sync flow",
    "Test the save shortcut",
    "Trace render latency",
    "Simplify the parser",
    "Document the data model",
    "Try an orthographic camera",
  ],
  [
    "Plan the week",
    "Send design feedback",
    "Review project notes",
    "Clear the inbox",
    "Book the train tickets",
    "Schedule a team check-in",
    "Pick up coffee beans",
    "Update the roadmap",
    "Organize the desk",
  ],
  [
    "Walk without headphones",
    "Evening reading ritual",
    "Take the long way home",
    "Keep a small sketchbook",
    "Listen to the rain",
    "Make time for drawing",
    "Call an old friend",
    "A quieter morning",
    "Photograph the evening light",
  ],
];

const offsets = [
  [-47, 3],
  [-13, 31],
  [26, 11],
  [55, -8],
  [9, -27],
  [-29, -24],
  [-64, -9],
  [41, 38],
  [-8, 3],
];

const mockHash = (s: string) =>
  Array.from(s).reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0, 7);

function placeMock(n: AtomicNote): AtomicNote {
  let c = samples.findIndex((a) => a.includes(n.text));
  const i = c < 0 ? mockHash(n.id) : samples[c].indexOf(n.text);
  if (c < 0) c = n.isTask ? 2 : mockHash(n.text) % 4;
  const t = clusters[c];
  const o = offsets[i % 9];
  const angle = [0, -0.45, 0.22, 0.7][c];
  return {
    ...n,
    clusterId: t.id,
    position: {
      x:
        t.centroid.x +
        o[0] * Math.cos(angle) -
        o[1] * Math.sin(angle) +
        (i > 8 ? i % 23 : 0),
      y:
        t.centroid.y +
        o[0] * Math.sin(angle) +
        o[1] * Math.cos(angle) +
        (i > 8 ? i % 19 : 0),
      z: ((i % 7) - 3) * 6,
    },
  };
}

export class MockSemanticEngine implements SemanticEngine {
  async processNotes(
    notes: AtomicNote[],
    _layout?: WorkspaceLayoutFile,
  ): Promise<SemanticGraphResult> {
    const nodes = notes.map(placeMock);
    const edges: SemanticEdge[] = [];
    for (const c of clusters) {
      const group = nodes.filter((n) => n.clusterId === c.id);
      group.forEach((n, i) => {
        for (const j of [i - 1, i - 3]) {
          if (j >= 0) {
            edges.push({ source: n.id, target: group[j].id, similarity: 0.78 });
          }
        }
      });
    }
    const heads = clusters
      .map((c) => nodes.find((n) => n.clusterId === c.id))
      .filter((n): n is AtomicNote => !!n);
    heads.slice(1).forEach((n, i) =>
      edges.push({ source: n.id, target: heads[i].id, similarity: 0.22 }),
    );
    return {
      nodes,
      edges,
      clusters,
      modelRevision: "mock-v1",
      backend: "local-hybrid",
    };
  }

  async onNoteAdded(
    note: AtomicNote,
    existingNotes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
  ) {
    const graph = await this.processNotes([...existingNotes, note], layout);
    return {
      node: graph.nodes.at(-1)!,
      newEdges: graph.edges.filter(
        (e) => e.source === note.id || e.target === note.id,
      ),
      clusters: graph.clusters,
    };
  }

  async computeKingEdges(kingNotes: AtomicNote[]): Promise<SemanticEdge[]> {
    const ids = new Set(kingNotes.map((n) => n.id));
    const graph = await this.processNotes(kingNotes);
    return graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  }

  async rebuildCache(
    notes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
  ): Promise<SemanticGraphResult> {
    return this.processNotes(notes, layout);
  }

  getStatus() {
    return {
      modelRevision: "mock-v1",
      backend: "local-hybrid" as const,
      pendingCount: 0,
    };
  }
}
