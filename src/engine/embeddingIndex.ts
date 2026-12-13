import {
  EMBEDDING_DIMENSION,
  hashContent,
  isLocalModel,
  prepareModelInput,
  validVector,
  type WebWorkerEmbedder,
} from "./embedder.ts";
import type { AtomicNote, CachedEmbeddingEntry, SemanticCacheFile } from "./types.ts";

export type EmbeddingIndex = {
  revision: string;
  entries: Map<string, CachedEmbeddingEntry>;
  settledLayout?: string;
};

// Version the input recipe independently of the model. Older cache files
// could contain neural and fallback vectors under a single model name.
function inputHash(text: string) {
  return "2-" + hashContent(text);
}

export function readIndex(cache: SemanticCacheFile | null, revision: string): EmbeddingIndex {
  const entries = new Map<string, CachedEmbeddingEntry>();
  if (!cache || cache.version !== 1 || cache.dimension !== EMBEDDING_DIMENSION ||
      typeof cache.modelRevision !== "string" || !cache.entries ||
      typeof cache.entries !== "object" || Array.isArray(cache.entries)) {
    return { entries, revision };
  }
  for (const [id, entry] of Object.entries(cache.entries)) {
    if (!entry || typeof entry.contentHash !== "string" ||
        !validVector(entry.vector, isLocalModel(cache.modelRevision))) continue;
    const pos = entry.autoPosition;
    entries.set(id, {
      contentHash: entry.contentHash,
      vector: entry.vector.slice(),
      autoPosition: pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)
        ? { x: pos.x, y: pos.y } : undefined,
      updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
    });
  }
  return {
    entries,
    revision: cache.modelRevision,
    settledLayout: typeof cache.settledLayout === "string" ? cache.settledLayout : undefined,
  };
}

/** A fast start is safe only if every model input can be served from
 * one known revision. A missing or stale row takes the normal worker path. */
export function restoreIndex(
  notes: readonly AtomicNote[], previous: EmbeddingIndex, requested: string,
) {
  if (previous.revision !== requested || previous.entries.size !== notes.length) return;
  const entries = new Map<string, CachedEmbeddingEntry>();
  for (const note of notes) {
    const saved = previous.entries.get(note.id);
    if (!saved || saved.contentHash !== inputHash(prepareModelInput(note)) || entries.has(note.id)) return;
    entries.set(note.id, { ...saved });
  }
  return { index: { ...previous, entries }, edited: new Set<string>(), removed: false };
}

// All asynchronous work happens on a private snapshot. A failed, cancelled
// or superseded rebuild must not leave half an index visible to search.
export async function stageIndex(
  notes: readonly AtomicNote[],
  previous: EmbeddingIndex,
  embedder: WebWorkerEmbedder,
  force: boolean,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  await embedder.ensureInitialized();
  signal?.throwIfAborted();
  const inputs = notes.map((note) => {
    const text = prepareModelInput(note);
    return { id: note.id, text, hash: inputHash(text) };
  });

  // The worker may switch to the local fallback during inference. In that
  // case discard all staged vectors and compute the whole Space consistently.
  for (let attempt = 0; attempt < 2; attempt++) {
    const revision = embedder.activeModelRevision;
    const edited = new Set<string>();
    const missing = new Map<string, number>();
    for (const { id, text, hash } of inputs) {
      if (previous.revision !== revision || previous.entries.get(id)?.contentHash !== hash) {
        edited.add(id);
      }
      if ((force || edited.has(id)) && !missing.has(text)) missing.set(text, missing.size);
    }
    const vectors = missing.size ? await embedder.embedBatch([...missing.keys()], signal) : [];
    signal?.throwIfAborted();
    if (embedder.activeModelRevision !== revision) continue;
    if (vectors.length !== missing.size) throw new Error("Incomplete local embedding index");

    const entries = new Map<string, CachedEmbeddingEntry>();
    const now = Date.now();
    for (const { id, text, hash } of inputs) {
      const prior = previous.entries.get(id);
      if (prior && !force && !edited.has(id)) {
        entries.set(id, { ...prior });
      } else {
        entries.set(id, {
          contentHash: hash,
          vector: vectors[missing.get(text)!],
          autoPosition: prior?.autoPosition,
          updatedAt: now,
        });
      }
    }
    const removed = [...previous.entries.keys()].some((id) => !entries.has(id));
    const index: EmbeddingIndex = { entries, revision, settledLayout: previous.settledLayout };
    return { index, edited, removed };
  }
  throw new Error("Local embedding backend changed during indexing");
}
