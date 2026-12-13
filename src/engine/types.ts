export type Point = { x: number; y: number };

export type CardDimensions = { width: number; height: number };

export type LinkReasonKind =
  | "embedding"
  | "recipient-context"
  | "shared-reference"
  | "wikilink"
  | "tag";

export interface LinkEvidence {
  kind: LinkReasonKind;
  label: string;
  rawCosine?: number;
  textScore: number;
  contextScore: number;
}

export interface AtomicNote {
  id: string;
  text: string;
  previewText?: string;
  /** Parsed prose with document ID links replaced by their readable aliases. */
  embeddingText?: string;
  /** Only set when reference prose differs from the displayed Markdown. Empty means no prose. */
  contextText?: string;
  /** Original journal row or its saved revision. Used by fingerprinted wikilinks. */
  journalHash?: string;
  /** Visible journal text occupying the slot of an unavailable numbered file. */
  revisionMissing?: true;
  markdown?: string;
  date: string;
  isTask: boolean;
  isCompleted: boolean;
  checklist?: { checked: number; total: number; firstChecked: boolean };
  clusterId?: string;
  position?: Point;
  pinned?: boolean;
  captureOrder?: number;
  embeddingPending?: boolean;
  /** Measured layout must account for an edit or unfinished settlement. */
  layoutChanged?: boolean;
}

export interface SemanticEdge {
  source: string;
  target: string;
  similarity: number;
  rawCosine?: number;
  evidence?: LinkEvidence;
}

export interface TopicCluster {
  id: string;
  label: string;
  color: string;
  centroid: Point;
  size?: number;
}

export interface NoteLayoutRecord {
  /** Hides the document in Lattice without touching the portable Markdown. */
  archivedAt?: number;
  /** Prevent a shifted scratchpad line from inheriting an unrelated pin or archive. */
  legacyLineHash?: string;
  /** This row belongs to a separate document, even if that file is temporarily missing. */
  legacyOverride?: true;
  id: string;
  date: string;
  x?: number;
  y?: number;
  pinned: boolean;
  captureOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceLayoutFile {
  version: 1;
  nextCaptureOrder: number;
  notes: Record<string, NoteLayoutRecord>;
}

export interface CachedEmbeddingEntry {
  contentHash: string;
  // Optional full Markdown fingerprint when the model input differs.
  contextHash?: string;
  vector: number[];
  autoPosition?: Point;
  updatedAt: number;
}

export interface SemanticCacheFile {
  version: 1;
  modelRevision: string;
  dimension: number;
  entries: Record<string, CachedEmbeddingEntry>;
  /** Last complete measured geometry, including the authored pins it followed. */
  settledLayout?: string;
}

export type EmbeddingModelId =
  | "Xenova/bge-small-en-v1.5"
  | "Xenova/all-MiniLM-L6-v2"
  | "local-hybrid-v1" // Accepted for compatibility. New indexes use v2.
  | "local-hybrid-v2";

export interface SemanticEngineConfig {
  modelId: EmbeddingModelId;
  similarityThreshold?: number;
  maxNominationsPerNote: number;
  enableContextRules: boolean;
  /** Let the rendered Space own placement using measured card sizes. */
  deferLayout?: boolean;
}

// All qualifying matches at full precision, indexed by note before graph nomination.
// Only held for the current Space, never part of the embedding cache.
export type PinMatch = { id: string; similarity: number; rawCosine: number };
export interface PinCandidates {
  get(id: string, pins?: ReadonlyMap<string, unknown>): PinMatch[] | undefined;
  /** Exact best match for each note against this live pin set, before graph pruning. */
  strongest?(pins: ReadonlyMap<string, unknown>): ReadonlyMap<string, Readonly<PinMatch>>;
}

export interface SemanticGraphResult {
  pinCandidates?: PinCandidates;
  nodes: AtomicNote[];
  edges: SemanticEdge[];
  clusters: TopicCluster[];
  modelRevision: string;
  backend: "transformers-wasm" | "local-hybrid";
}

export interface PhysicsSpacingSettings {
  nodeDistance: number;
  kingDistance: number;
}

export interface AutoPlaceRequest {
  seq: number;
  kingIds: string[];
  kingEdges: SemanticEdge[];
  kingDistance?: number;
}

export interface SemanticEngine {
  processNotes(
    notes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
    signal?: AbortSignal,
  ): Promise<SemanticGraphResult>;
  onNoteAdded(
    note: AtomicNote,
    existingNotes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
  ): Promise<{
    node: AtomicNote;
    newEdges: SemanticEdge[];
    clusters: TopicCluster[];
  }>;
  computeKingEdges(kingNotes: AtomicNote[], signal?: AbortSignal): Promise<SemanticEdge[]>;
  rebuildCache(
    notes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
    signal?: AbortSignal,
  ): Promise<SemanticGraphResult>;
  getStatus(): {
    modelRevision: string;
    backend: "transformers-wasm" | "local-hybrid";
    pendingCount: number;
  };
}
