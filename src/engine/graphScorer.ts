import { createContextIndex, type ContextAttractionResult } from "./contextScorer.ts";
import { EMBEDDING_DIMENSION } from "./embedder.ts";
import type { EmbeddingIndex } from "./embeddingIndex.ts";
import type {
  AtomicNote, PinCandidates, PinMatch, SemanticEdge, SemanticEngineConfig,
} from "./types.ts";

// Floors on normalized attraction, after model calibration and context rules.
const MUTUAL_MIN = 0.10;
const ONE_WAY_MIN = 0.22;
const EAGER_PIN_LIMIT = 128;

type Pair = {
  raw: number;
  text: number;
  context?: ContextAttractionResult;
  attraction: number;
};

function squaredNorm(v: number[]) {
  let sum = 0;
  for (let k = 0; k < v.length; k++) sum += v[k] * v[k];
  return sum;
}

function pairScorer(
  notes: readonly AtomicNote[],
  index: EmbeddingIndex,
  threshold: number,
  enableContext: boolean,
  scope?: readonly AtomicNote[],
) {
  const vectors = notes.map((note) => index.entries.get(note.id)!.vector);
  const squared = vectors.map(squaredNorm);
  const norms = squared.map(Math.sqrt);
  // Put candidates first, keeping the pair indices local. Context-only
  // documents contribute evidence but must never appear in the returned edges.
  let contextNotes = notes;
  if (enableContext && scope?.length) {
    const ids = new Set(notes.map(n => n.id));
    contextNotes = [...notes, ...scope.filter(n => !ids.has(n.id))];
  }
  const context = enableContext ? createContextIndex(contextNotes) : undefined;

  // Precompute both norms once per note. Keep double precision, including
  // accumulation order, so sub-decimal differences still choose the same pin.
  function cosine(i: number, j: number): number {
    const scale = norms[i] * norms[j];
    if (!scale) return 0;
    const a = vectors[i], b = vectors[j];
    if (a === b) return Math.min(1, squared[i] / scale);
    let dot = 0;
    for (let k = 0; k < EMBEDDING_DIMENSION; k += 8) {
      dot += a[k] * b[k];
      dot += a[k + 1] * b[k + 1];
      dot += a[k + 2] * b[k + 2];
      dot += a[k + 3] * b[k + 3];
      dot += a[k + 4] * b[k + 4];
      dot += a[k + 5] * b[k + 5];
      dot += a[k + 6] * b[k + 6];
      dot += a[k + 7] * b[k + 7];
    }
    return Math.max(-1, Math.min(1, dot / scale));
  }

  function score(i: number, j: number): Pair {
    const raw = cosine(i, j);
    const text = raw > threshold && threshold < 1 && (!context || context.allowsText(i, j))
      ? (raw - threshold) / (1 - threshold) : 0;
    const ctx = context?.pair(i, j);
    return { raw, text, context: ctx, attraction: Math.max(text, ctx?.score ?? 0) };
  }
  return { score, vectors, reuseKey: context?.reuseKey ?? "", explicit: context?.explicit ?? [] };
}

function asEdge(a: string, b: string, pair: Pair): SemanticEdge {
  const { context, raw, text, attraction } = pair;
  const round = (x: number) => Math.round(x * 10000) / 10000;
  const reason = context && (context.bypassTopK || context.score > text) ? context.evidence : undefined;
  return {
    source: a < b ? a : b,
    target: a < b ? b : a,
    similarity: round(attraction),
    rawCosine: round(raw),
    evidence: {
      kind: reason?.kind ?? "embedding",
      label: reason?.label ?? "Semantic similarity",
      rawCosine: round(raw),
      textScore: round(text),
      contextScore: round(context?.score ?? 0),
    },
  };
}

const match = (id: string, pair: Pair): PinMatch =>
  ({ id, similarity: pair.attraction, rawCosine: pair.raw });
const byAttraction = (a: PinMatch, b: PinMatch) =>
  b.similarity - a.similarity || a.id.localeCompare(b.id);

// A dense 5,000-note Space can have 25 million directed pin candidates.
// The simulation only needs a row against the live pins, including a new
// drag. Compute these exact unpruned scores on demand for large Spaces.
function livePins(
  notes: readonly AtomicNote[],
  score: (i: number, j: number) => Pair,
): PinCandidates {
  const byId = new Map(notes.map((n, i) => [n.id, i]));
  return {
    get(id, pins) {
      const i = byId.get(id);
      if (i === undefined) return;
      const matches: PinMatch[] = [];
      for (const other of (pins ?? byId).keys()) {
        const j = byId.get(other);
        if (j === undefined || i === j) continue;
        const pair = score(Math.min(i, j), Math.max(i, j));
        if (pair.attraction >= MUTUAL_MIN) matches.push(match(other, pair));
      }
      return matches.length ? matches.sort(byAttraction) : undefined;
    },
  };
}

type Nomination = { other: number; pair: Pair };

function nominate(
  list: Nomination[],
  other: number,
  pair: Pair,
  cap: number,
  rank: number[],
) {
  let at = list.length;
  while (at > 0) {
    const prev = list[at - 1];
    if (prev.pair.attraction > pair.attraction ||
        (prev.pair.attraction === pair.attraction && rank[prev.other] < rank[other])) break;
    at--;
  }
  if (at >= cap) return;
  list.splice(at, 0, { other, pair });
  if (list.length > cap) list.pop();
}

export type GraphMemo = {
  notes: readonly AtomicNote[];
  vectors: number[][];
  nominations: Nomination[][];
  threshold: number;
  reuseKey: string;
};

// Reuse a shortlist only when all unchanged pairwise scores are guaranteed
// identical. Recompute changed rows and any row whose former top K included
// one of them (its old fourth place may now be third). All other rows only
// need to consider the changed or appended notes as new challengers.
function reusableRows(
  memo: GraphMemo,
  notes: readonly AtomicNote[],
  vectors: number[][],
) {
  if (memo.notes.length > notes.length) return;
  const changed = new Set<number>();
  for (let i = 0; i < notes.length; i++) {
    const prev = memo.notes[i], note = notes[i];
    if (prev && prev.id !== note.id) return;
    if (!prev || memo.vectors[i] !== vectors[i] || prev.text !== note.text ||
        prev.markdown !== note.markdown || prev.captureOrder !== note.captureOrder) changed.add(i);
  }
  const dirty = new Set(changed);
  memo.nominations.forEach((list, i) => {
    if (list.some(({ other }) => changed.has(other))) dirty.add(i);
  });
  if (dirty.size > notes.length / 3) return;
  return { dirty, changed };
}

export async function scoreGraph(
  notes: readonly AtomicNote[],
  index: EmbeddingIndex,
  threshold: number,
  config: SemanticEngineConfig,
  { includePins, signal, previous, scope }: {
    includePins: boolean;
    signal?: AbortSignal;
    previous?: GraphMemo;
    scope?: readonly AtomicNote[];
  },
): Promise<{ edges: SemanticEdge[]; pinCandidates: PinCandidates; memo?: GraphMemo }> {
  const n = notes.length;
  const edges: SemanticEdge[] = [];
  const pins = new Map<string, PinMatch[]>();
  if (n < 2) return { edges, pinCandidates: pins };
  const { score, vectors, reuseKey, explicit } = pairScorer(notes, index, threshold, config.enableContextRules, scope);
  const eager = includePins && n <= EAGER_PIN_LIMIT;
  const cap = Math.max(0, config.maxNominationsPerNote);
  const remember = includePins && !eager;
  const reuse = remember && previous?.reuseKey === reuseKey && previous.threshold === threshold
    ? reusableRows(previous, notes, vectors) : undefined;
  const nominations: Nomination[][] = Array.from({ length: n }, (_, i) =>
    reuse && !reuse.dirty.has(i) ? previous!.nominations[i].slice() : []);
  const rank = new Array<number>(n);
  notes.map((_, i) => i).sort((a, b) => notes[a].id.localeCompare(notes[b].id))
    .forEach((id, position) => { rank[id] = position; });

  function addPin(a: string, b: string, pair: Pair) {
    const row = pins.get(a) ?? [];
    row.push(match(b, pair));
    pins.set(a, row);
  }

  let slice = performance.now();
  const stride = Math.max(1, Math.floor(4096 / n));
  const rows = reuse ? [...reuse.dirty] : notes.map((_, i) => i);
  for (const [row, i] of rows.entries()) {
    if (n >= 192 && row % stride === 0 && typeof window !== "undefined" &&
        performance.now() - slice >= 7) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      slice = performance.now();
    }
    for (let j = reuse ? 0 : i + 1; j < n; j++) {
      if (reuse && j <= i && reuse.dirty.has(j)) continue;
      const pair = j < i ? score(j, i) : score(i, j);
      if (pair.attraction < MUTUAL_MIN) continue;
      if (eager) {
        addPin(notes[i].id, notes[j].id, pair);
        addPin(notes[j].id, notes[i].id, pair);
      }
      if (!pair.context?.bypassTopK && cap > 0) {
        nominate(nominations[i], j, pair, cap, rank);
        if (!reuse || reuse.dirty.has(j) || reuse.changed.has(i)) {
          nominate(nominations[j], i, pair, cap, rank);
        }
      }
    }
  }

  // Author-specified edges survive nomination limits and incremental passes.
  for (const [i, j] of explicit) {
    if (i < n && j < n) edges.push(asEdge(notes[i].id, notes[j].id, score(i, j)));
  }

  // Weak matches require mutual nomination. Emit each undirected edge once.
  for (let i = 0; i < n; i++) {
    for (const { other, pair } of nominations[i]) {
      const mutual = nominations[other].some((entry) => entry.other === i);
      if (mutual ? other < i : pair.attraction < ONE_WAY_MIN) continue;
      edges.push(asEdge(notes[i].id, notes[other].id, pair));
    }
  }
  for (const matches of pins.values()) matches.sort(byAttraction);
  edges.sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
  return {
    edges,
    pinCandidates: includePins && !eager ? livePins(notes, score) : pins,
    memo: remember ? { notes, vectors, nominations, threshold, reuseKey } : undefined,
  };
}
