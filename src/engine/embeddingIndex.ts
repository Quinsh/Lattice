import { usableCoordinate } from "./coordinates.ts";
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

// The app build includes a digest of its local weights and tokenizer. Standalone
// Node clients with a supplied embedder rely on the explicit model revision.
declare const __LATTICE_MODEL_FINGERPRINT__: string;
const assetPrefix = typeof __LATTICE_MODEL_FINGERPRINT__ === "string"
  ? __LATTICE_MODEL_FINGERPRINT__.slice(0, 24) + "-" : "";

// Version the input recipe independently of the model. Older cache files
// could mix backends or use a stale browser-cached tokenizer and weights.
function inputHash(text: string) {
  return "3-" + assetPrefix + hashContent(text);
}

// The embedding input is deliberately short. A link, heading or line break
// outside that input may still change measured layout or graph relationships.
const prepared = new WeakMap<AtomicNote, {
  id: string; source: string; plain: string; prose?: string; text: string; hash: string; contextHash?: string;
}>();

function inputFor(note: AtomicNote) {
  const source = note.markdown ?? note.text;
  const prior = prepared.get(note);
  const prose = note.contextText;
  const plain = note.embeddingText || note.text || source;
  if (prior && prior.id === note.id && prior.source === source && prior.plain === plain && prior.prose === prose) return prior;
  const text = prepareModelInput(note);
  // Canonical script cues can change well past the model's input limit.
  // Expire that layout once while retaining unchanged prefix vectors.
  const canonical = plain.normalize();
  const input = {
    id: note.id, source, plain, prose, text, hash: inputHash(text),
    // A new prose interpretation can change gravity without invalidating
    // embeddings. Leave caches for unaffected notebooks alone.
    contextHash: note.embeddingText || canonical !== plain ? hashContent(JSON.stringify([source, prose, canonical]))
      : prose !== undefined ? hashContent(JSON.stringify([source, prose]))
      : source === text ? undefined : hashContent(source),
  };
  prepared.set(note, input);
  return input;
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
      contextHash: typeof entry.contextHash === "string" ? entry.contextHash : undefined,
      vector: entry.vector.slice(),
      autoPosition: pos && usableCoordinate(pos.x) && usableCoordinate(pos.y)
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
    const { hash, contextHash } = inputFor(note);
    if (!saved || saved.contentHash !== hash || saved.contextHash !== contextHash || entries.has(note.id)) return;
    entries.set(note.id, { ...saved });
  }
  return { index: { ...previous, entries }, edited: new Set<string>(), removed: false };
}

export type IncompleteIndex = {
  revision: string;
  rebuild?: symbol;
  vectors: Map<string, number[]>;
};

type IndexJob = {
  prior?: IncompleteIndex;
  begin: (stage: IncompleteIndex) => void;
  progress: (done: number, total: number) => void;
};

// All asynchronous work happens on a private snapshot. A failed, cancelled
// or superseded rebuild must not leave half an index visible to search.
export async function stageIndex(
  notes: readonly AtomicNote[],
  previous: EmbeddingIndex,
  embedder: WebWorkerEmbedder,
  rebuild?: symbol,
  signal?: AbortSignal,
  job?: IndexJob,
) {
  signal?.throwIfAborted();
  await embedder.ensureInitialized();
  signal?.throwIfAborted();
  const inputs = notes.map(inputFor);

  // The worker may switch to the local fallback during inference. In that
  // case discard all staged vectors and compute the whole Space consistently.
  for (let attempt = 0; attempt < 2; attempt++) {
    const revision = embedder.activeModelRevision;
    const edited = new Set<string>();
    const missing = new Set<string>();
    for (const { id, text, hash, contextHash } of inputs) {
      const prior = previous.entries.get(id);
      const changed = previous.revision !== revision || prior?.contentHash !== hash;
      if (changed || prior?.contextHash !== contextHash) edited.add(id);
      if (rebuild || changed) missing.add(text);
    }
    // Only completed inputs from the same rebuild can survive an edit.
    // Ordinary indexing has its own sequence (both tokens undefined).
    const prior = job?.prior;
    const completed = prior?.revision === revision && prior.rebuild === rebuild
      ? prior.vectors : undefined;
    const vectors = new Map<string, number[]>();
    const todo: string[] = [];
    for (const text of missing) {
      const ready = completed?.get(text);
      if (ready) vectors.set(text, ready);
      else todo.push(text);
    }
    job?.begin({ revision, rebuild, vectors });
    if (missing.size) job?.progress(vectors.size, missing.size);
    if (todo.length) {
      await embedder.embedBatch(todo, signal, (i, vector) => {
        if (embedder.activeModelRevision !== revision || signal?.aborted) return;
        vectors.set(todo[i], vector);
        job?.progress(vectors.size, missing.size);
      });
    }
    signal?.throwIfAborted();
    if (embedder.activeModelRevision !== revision) continue;
    if (vectors.size !== missing.size) throw new Error("Incomplete local embedding index");

    const entries = new Map<string, CachedEmbeddingEntry>();
    const now = Date.now();
    for (const { id, text, hash, contextHash } of inputs) {
      const prior = previous.entries.get(id);
      if (!rebuild && previous.revision === revision && prior?.contentHash === hash) {
        entries.set(id, { ...prior, contextHash });
      } else {
        entries.set(id, {
          contentHash: hash, contextHash,
          vector: vectors.get(text)!,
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
