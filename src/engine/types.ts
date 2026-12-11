export type Point = { x: number; y: number; z: number };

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
  markdown?: string;
  date: string;
  isTask: boolean;
  isCompleted: boolean;
  clusterId?: string;
  position?: Point;
  pinned?: boolean;
  captureOrder?: number;
  embeddingPending?: boolean;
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
  id: string;
  date: string;
  x?: number;
  y?: number;
  z?: number;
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
  vector: number[];
  autoPosition?: Point;
  updatedAt: number;
}

export interface SemanticCacheFile {
  version: 1;
  modelRevision: string;
  dimension: number;
  entries: Record<string, CachedEmbeddingEntry>;
}

export type EmbeddingModelId =
  | "Xenova/bge-small-en-v1.5"
  | "Xenova/all-MiniLM-L6-v2"
  | "local-hybrid-v1";

export interface SemanticEngineConfig {
  modelId: EmbeddingModelId;
  similarityThreshold?: number;
  maxNominationsPerNote: number;
  enableContextRules: boolean;
  enableCrossDayLinks: boolean;
}

export interface SemanticGraphResult {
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
  date: string;
  kingIds: string[];
  kingEdges: SemanticEdge[];
  kingDistance?: number;
}

export interface SemanticEngine {
  processNotes(
    notes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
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
  computeKingEdges(kingNotes: AtomicNote[]): Promise<SemanticEdge[]>;
  rebuildCache(
    notes: AtomicNote[],
    layout?: WorkspaceLayoutFile,
  ): Promise<SemanticGraphResult>;
  getStatus(): {
    modelRevision: string;
    backend: "transformers-wasm" | "local-hybrid";
    pendingCount: number;
  };
}
