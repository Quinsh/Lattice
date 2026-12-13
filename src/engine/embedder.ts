import type { AtomicNote, EmbeddingModelId } from "./types.ts";

export const EMBEDDING_DIMENSION = 384;
export const LOCAL_REVISION = "local-hybrid-v2";

export function isLocalModel(model: string) {
  return model === LOCAL_REVISION || model === "local-hybrid-v1";
}

export const MODEL_CALIBRATION_PROFILES: Record<
  EmbeddingModelId,
  { threshold: number; label: string }
> = {
  "local-hybrid-v1": {
    threshold: 0.34,
    label: "Local Hybrid 384-D (Air-Gapped)",
  },
  [LOCAL_REVISION]: {
    threshold: 0.34,
    label: "Local Hybrid 384-D (Unicode)",
  },
  "Xenova/bge-small-en-v1.5": {
    threshold: 0.56,
    label: "BGE Small EN v1.5 (ONNX)",
  },
  "Xenova/all-MiniLM-L6-v2": {
    threshold: 0.26,
    label: "all-MiniLM-L6-v2 (ONNX)",
  },
};

/**
 * Prepare full jot prose for embedding:
 * - Strips leading task checkbox syntax (`- [ ] `, `- [x] `, `[ ] `, `[x] `)
 * - Normalizes whitespace
 * - Does NOT prepend date or task marker
 * - Caps at 2048 characters
 */
export function prepareModelInput(note: AtomicNote): string {
  return normalizeInput(note.embeddingText || note.text || note.markdown || "");
}

export function normalizeInput(raw: string): string {
  const cleaned = raw.normalize()
    .replace(/^[^\S\r\n]*[-*+]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^[^\S\r\n]*\[[ xX]\]\s+/gm, "")
    .replace(/^[^\S\r\n]*[-*+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 2048);
}

/**
 * Deterministic 64-bit FNV-1a hex hash over UTF-8 bytes of the model input.
 */
export function hashContent(input: string): string {
  const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
  const FNV_PRIME = 0x100000001b3n;
  const MASK_64 = 0xffffffffffffffffn;

  let hash = FNV_OFFSET_BASIS;
  const bytes = new TextEncoder().encode(input);
  for (let i = 0; i < bytes.length; i++) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * FNV_PRIME) & MASK_64;
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * L2-normalize a vector into a standard number[] of unit norm (or zeros if degenerate).
 */
export function l2Normalize(vec: Float32Array | number[]): number[] {
  const len = vec.length;
  let normSq = 0;
  for (let i = 0; i < len; i++) {
    const v = vec[i];
    normSq += v * v;
  }
  const out = new Array<number>(len);
  if (normSq <= 1e-24) {
    out.fill(0);
    return out;
  }
  const invNorm = 1 / Math.sqrt(normSq);
  for (let i = 0; i < len; i++) {
    out[i] = vec[i] * invNorm;
  }
  return out;
}

/**
 * Cosine similarity between two equal-length vectors (clamped to [-1, 1]).
 */
export function cosineSimilarity(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normASq = 0;
  let normBSq = 0;
  for (let i = 0; i < len; i++) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    normASq += av * av;
    normBSq += bv * bv;
  }
  if (normASq <= 1e-24 || normBSq <= 1e-24) return 0;
  const sim = dot / (Math.sqrt(normASq) * Math.sqrt(normBSq));
  return Math.max(-1, Math.min(1, sim));
}

const STOPWORDS = new Set([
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
  "been",
  "being",
  "am",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "and",
  "or",
  "but",
  "if",
  "then",
  "so",
  "into",
  "about",
  "near",
  "up",
  "out",
  "off",
  "over",
  "under",
  "my",
  "your",
  "his",
  "her",
  "our",
  "their",
  "me",
  "you",
  "we",
  "they",
  "i",
  "do",
  "did",
  "does",
  "have",
  "has",
  "had",
  "will",
  "would",
  "can",
  "could",
  "should",
  "just",
  "very",
  "more",
  "some",
  "any",
  "no",
  "not",
]);

const IRREGULAR_STEMS: Record<string, string[]> = {
  emails: ["email"],
  emailing: ["email"],
  emailed: ["email"],
  trains: ["train"],
  writing: ["write"],
  written: ["write"],
  wrote: ["write"],
  writes: ["write"],
  walking: ["walk"],
  walked: ["walk"],
  walks: ["walk"],
  priorities: ["priority"],
  booking: ["book"],
  booked: ["book"],
  books: ["book"],
  drafting: ["draft"],
  drafted: ["draft"],
  drafts: ["draft"],
  notes: ["note"],
  noting: ["note"],
  noted: ["note"],
  thinking: ["think"],
  thoughts: ["think"],
  thought: ["think"],
  planning: ["plan"],
  planned: ["plan"],
  plans: ["plan"],
  filters: ["filter"],
  tickets: ["ticket"],
  beans: ["bean"],
  errands: ["errand"],
  meetings: ["meeting"],
  cards: ["card"],
  links: ["link"],
  constellations: ["constellation"],
  patterns: ["pattern"],
  references: ["reference"],
  tasks: ["task"],
  ideas: ["idea"],
  coldmail: ["coldmail", "email", "mail", "outreach"],
  coldmails: ["coldmail", "email", "mail", "outreach"],
  "cold-mail": ["coldmail", "email", "mail", "outreach"],
  followup: ["followup", "follow", "outreach"],
  "follow-up": ["followup", "follow", "outreach"],
  checkin: ["checkin", "check", "meeting"],
  "check-in": ["checkin", "check", "meeting"],
  groceries: ["grocery"],
  supplies: ["supply"],
  studies: ["study"],
  entries: ["entry"],
  replies: ["reply"],
  replied: ["reply"],
  replying: ["reply"],
  sent: ["send"],
  sending: ["send"],
  sends: ["send"],
  bought: ["buy"],
  buying: ["buy"],
  buys: ["buy"],
  reading: ["read"],
  reads: ["read"],
  sketching: ["sketch"],
  sketched: ["sketch"],
  sketches: ["sketch"],
  drawing: ["draw"],
  drawn: ["draw"],
  drew: ["draw"],
  draws: ["draw"],
  listening: ["listen"],
  listened: ["listen"],
  listens: ["listen"],
  quieter: ["quiet"],
  quietly: ["quiet"],
  slower: ["slow"],
  slowly: ["slow"],
  organizing: ["organize"],
  organized: ["organize"],
  organizes: ["organize"],
  scheduling: ["schedule"],
  scheduled: ["schedule"],
  schedules: ["schedule"],
  updating: ["update"],
  updated: ["update"],
  updates: ["update"],
  reviewing: ["review"],
  reviewed: ["review"],
  reviews: ["review"],
  prototyping: ["prototype"],
  prototyped: ["prototype"],
  prototypes: ["prototype"],
  rendering: ["render"],
  rendered: ["render"],
  renders: ["render"],
  parsing: ["parse"],
  parsed: ["parse"],
  parses: ["parse"],
  simplifying: ["simplify"],
  simplified: ["simplify"],
  documenting: ["document"],
  documented: ["document"],
  documents: ["document"],
  exploring: ["explore"],
  explored: ["explore"],
  explores: ["explore"],
  photographing: ["photograph"],
  photographed: ["photograph"],
};

function stemToken(token: string): string[] {
  const lower = token.toLowerCase();
  if (Object.hasOwn(IRREGULAR_STEMS, lower)) {
    return IRREGULAR_STEMS[lower];
  }
  if (lower.length <= 3) return [lower];

  let stem = lower;
  if (stem.endsWith("ies") && stem.length > 4) {
    stem = stem.slice(0, -3) + "y";
  } else if (stem.endsWith("ing") && stem.length > 5) {
    const base = stem.slice(0, -3);
    stem = base.length >= 3 ? base : stem;
  } else if (stem.endsWith("ed") && stem.length > 4) {
    const base = stem.slice(0, -2);
    stem = base.length >= 3 ? base : stem;
  } else if (stem.endsWith("es") && stem.length > 4) {
    if (
      stem.endsWith("ches") ||
      stem.endsWith("shes") ||
      stem.endsWith("xes") ||
      stem.endsWith("sses")
    ) {
      stem = stem.slice(0, -2);
    } else {
      stem = stem.slice(0, -1);
    }
  } else if (stem.endsWith("s") && !stem.endsWith("ss") && stem.length > 3) {
    stem = stem.slice(0, -1);
  }
  return [stem];
}

interface ConceptAnchor {
  id: string;
  slot: number;
  keywords: Set<string>;
}

// Each concept anchor occupies an orthogonal slice (stride 12 across 384 dims = 32 dims/anchor)
// so unrelated semantic concepts have zero cross-talk.
const CONCEPT_ANCHORS: ConceptAnchor[] = [
  {
    id: "outreach",
    slot: 0,
    keywords: new Set([
      "write",
      "draft",
      "compose",
      "send",
      "coldmail",
      "email",
      "mail",
      "outreach",
      "message",
      "ping",
      "reply",
      "follow",
      "followup",
      "invite",
      "contact",
      "reach",
      "recipient",
      "newsletter",
      "pitch",
      "letter",
    ]),
  },
  {
    id: "travel",
    slot: 1,
    keywords: new Set([
      "travel",
      "trip",
      "train",
      "rail",
      "station",
      "subway",
      "metro",
      "hotel",
      "stay",
      "room",
      "flight",
      "fly",
      "airport",
      "ticket",
      "book",
      "reserve",
      "reservation",
      "commute",
      "depart",
      "departure",
      "arrive",
      "arrival",
      "transit",
      "itinerary",
      "pack",
      "packing",
      "luggage",
    ]),
  },
  {
    id: "shopping",
    slot: 2,
    keywords: new Set([
      "buy",
      "purchase",
      "shop",
      "shopping",
      "pick",
      "pickup",
      "coffee",
      "filter",
      "bean",
      "espresso",
      "grocery",
      "milk",
      "bread",
      "store",
      "market",
      "errand",
      "supply",
      "order",
      "refill",
      "laundry",
      "pharmacy",
    ]),
  },
  {
    id: "engineering",
    slot: 3,
    keywords: new Set([
      "code",
      "prototype",
      "render",
      "parser",
      "parse",
      "architecture",
      "sync",
      "latency",
      "orthographic",
      "camera",
      "data",
      "model",
      "node",
      "shortcut",
      "save",
      "build",
      "debug",
      "compile",
      "typescript",
      "wasm",
      "onnx",
      "worker",
      "cache",
      "layout",
      "physics",
      "interface",
      "map",
      "view",
      "test",
      "trace",
      "document",
      "schema",
      "api",
      "local",
      "tune",
      "simplify",
      "bug",
      "fix",
      "react",
      "frontend",
      "component",
      "ui",
      "css",
      "vite",
      "tauri",
      "rust",
      "backend",
      "server",
      "database",
      "sql",
      "refactor",
      "error",
    ]),
  },
  {
    id: "spatial-memory",
    slot: 4,
    keywords: new Set([
      "spatial",
      "memory",
      "research",
      "constellation",
      "cognitive",
      "associative",
      "think",
      "garden",
      "metaphor",
      "question",
      "explore",
      "pattern",
      "place",
      "mind",
      "concept",
      "theory",
      "paper",
      "study",
      "insight",
      "note",
      "graph",
      "semantic",
      "embedding",
      "revisit",
    ]),
  },
  {
    id: "planning",
    slot: 5,
    keywords: new Set([
      "plan",
      "roadmap",
      "schedule",
      "meeting",
      "checkin",
      "team",
      "week",
      "tomorrow",
      "priority",
      "outline",
      "review",
      "project",
      "feedback",
      "organize",
      "desk",
      "task",
      "todo",
      "agenda",
      "deadline",
      "milestone",
      "sprint",
      "calendar",
      "inbox",
      "clear",
    ]),
  },
  {
    id: "personal",
    slot: 6,
    keywords: new Set([
      "walk",
      "headphone",
      "headphones",
      "evening",
      "morning",
      "read",
      "ritual",
      "sketch",
      "sketchbook",
      "draw",
      "rain",
      "listen",
      "quiet",
      "friend",
      "photograph",
      "light",
      "calm",
      "slow",
      "journal",
      "meditate",
      "breathe",
      "rest",
      "long",
      "home",
    ]),
  },
  {
    id: "security",
    slot: 7,
    keywords: new Set([
      "recovery",
      "backup",
      "password",
      "login",
      "reset",
      "2fa",
      "auth",
      "security",
      "credential",
      "account",
      "verify",
    ]),
  },
  {
    id: "dining",
    slot: 8,
    keywords: new Set([
      "dining",
      "dinner",
      "lunch",
      "breakfast",
      "restaurant",
      "italian",
      "sushi",
      "pizza",
      "pasta",
      "cook",
      "cooking",
      "recipe",
      "meal",
      "cafe",
      "brunch",
      "menu",
      "kitchen",
      "bake",
      "pie",
      "eat",
    ]),
  },
  {
    id: "fitness",
    slot: 9,
    keywords: new Set([
      "gym",
      "workout",
      "exercise",
      "run",
      "running",
      "jog",
      "lift",
      "weights",
      "cardio",
      "yoga",
      "stretch",
      "swim",
      "bike",
      "cycling",
      "fitness",
      "health",
      "doctor",
      "dentist",
      "clinic",
      "vet",
      "appointment",
    ]),
  },
  {
    id: "finance",
    slot: 10,
    keywords: new Set([
      "pay",
      "bill",
      "electricity",
      "utility",
      "rent",
      "mortgage",
      "bank",
      "statement",
      "invoice",
      "tax",
      "budget",
      "expense",
      "receipt",
      "transfer",
      "salary",
      "credit",
      "accountant",
    ]),
  },
  {
    id: "ai-ml",
    slot: 11,
    keywords: new Set([
      "machine",
      "learning",
      "neural",
      "network",
      "transformer",
      "llm",
      "ai",
      "ml",
      "gpu",
      "training",
      "dataset",
      "inference",
      "weights",
      "prompt",
      "eval",
      "benchmark",
    ]),
  },
];

const SECURITY_TRIGGER_WORDS = CONCEPT_ANCHORS[7].keywords;

function hashString32(str: string, seed: number): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function addSignedFeature(
  vec: Float32Array,
  featureKey: string,
  weight: number,
  seed: number,
): void {
  const h1 = hashString32(featureKey, seed);
  const h2 = hashString32(featureKey, seed ^ 0x9e3779b9);
  const idx1 = h1 % EMBEDDING_DIMENSION;
  // The bucket count is even. Using the low bit for the sign gives every
  // collision in one bucket the same sign, especially biasing long notes.
  const sign1 = (h1 >>> 31) === 0 ? 1 : -1;
  const idx2 = h2 % EMBEDDING_DIMENSION;
  const sign2 = (h2 >>> 31) === 0 ? 1 : -1;
  vec[idx1] += sign1 * weight;
  vec[idx2] += sign2 * weight * 0.7;
}

function addConceptAnchor(
  vec: Float32Array,
  slot: number,
  weight: number,
): void {
  const stride = 12;
  for (let i = slot; i < EMBEDDING_DIMENSION; i += stride) {
    const sign = ((i / stride + slot) | 0) % 2 === 0 ? 1 : -1;
    vec[i] += sign * weight;
  }
}

const EMAIL_TOKEN_RE = /\b[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}\b/gi;
const HANDLE_TOKEN_RE = /(?:^|\s)@[A-Za-z0-9_.-]{2,}/g;

/**
 * Deterministic 384-D offline hybrid embedder combining:
 * 1. Light morphological stemming
 * 2. Signed character 3-gram & 4-gram subword projections
 * 3. Token unigram + bigram signed feature hashing (stopword-filtered)
 * 4. Orthogonal semantic concept anchors
 *
 * Bare email addresses and @handles are hashed as opaque literal tokens and do not
 * emit outreach/email concept signals, leaving recipient pairing to contextScorer.
 */
export class LocalHybridEmbedder {
  readonly modelRevision = LOCAL_REVISION;
  readonly backend = "local-hybrid" as const;

  embedSync(text: string): number[] {
    const normalized = text.normalize("NFKC").trim();
    if (!normalized) {
      return new Array<number>(EMBEDDING_DIMENSION).fill(0);
    }

    const opaqueTokens: string[] = [];
    // Isolate email addresses & @handles so their domains (.com/.edu/gmail) and '@'
    // never create spurious subword or outreach-concept overlap.
    const masked = normalized
      .replace(EMAIL_TOKEN_RE, (match) => {
        opaqueTokens.push(`addr:${match.toLowerCase()}`);
        return " ";
      })
      .replace(HANDLE_TOKEN_RE, (match) => {
        const clean = match.trim().toLowerCase();
        opaqueTokens.push(`handle:${clean}`);
        return " ";
      });

    const rawWords = masked
      .toLowerCase()
      .replace(/['’]/g, "")
      .split(/[^\p{L}\p{N}\p{M}#]+/u)
      .filter(Boolean);

    const stemmedTokens: string[] = [];
    const subwordWords: string[] = [];
    for (const raw of rawWords) {
      if (/[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(raw)) {
        const letters = Array.from(raw.replace(/^#/, ""));
        if (letters.length === 1) stemmedTokens.push(letters[0]);
        for (let i = 1; i < letters.length; i++) {
          stemmedTokens.push(letters[i - 1] + letters[i]);
        }
        subwordWords.push(raw);
        continue;
      }
      if (raw.startsWith("#")) {
        const tag = raw.slice(1);
        if (tag && !STOPWORDS.has(tag)) {
          stemmedTokens.push(tag);
          subwordWords.push(tag);
        }
        continue;
      }
      if (STOPWORDS.has(raw)) continue;
      const stems = stemToken(raw);
      for (const s of stems) {
        if (!STOPWORDS.has(s)) {
          stemmedTokens.push(s);
        }
      }
      if (stems[0] && !STOPWORDS.has(stems[0])) {
        subwordWords.push(stems[0]);
      }
    }

    const hasSecurityContext = stemmedTokens.some((t) =>
      SECURITY_TRIGGER_WORDS.has(t),
    );

    const anchorVec = new Float32Array(EMBEDDING_DIMENSION);
    const uniVec = new Float32Array(EMBEDDING_DIMENSION);
    const biVec = new Float32Array(EMBEDDING_DIMENSION);
    const charVec = new Float32Array(EMBEDDING_DIMENSION);

    // 1. Opaque contact tokens (exact match only)
    for (const tok of opaqueTokens) {
      addSignedFeature(uniVec, tok, 1.0, 0x1111);
    }

    // 2. Concept anchors
    for (const tok of stemmedTokens) {
      for (const anchor of CONCEPT_ANCHORS) {
        if (
          hasSecurityContext &&
          anchor.id === "outreach" &&
          (tok === "email" || tok === "mail" || tok === "message" || tok === "send")
        ) {
          continue;
        }
        if (anchor.keywords.has(tok)) {
          const weight =
            anchor.id === "personal" && (tok === "home" || tok === "long")
              ? 0.45
              : 1.0;
          addConceptAnchor(anchorVec, anchor.slot, weight);
        }
      }
    }

    // 3. Token unigrams
    for (const tok of stemmedTokens) {
      addSignedFeature(uniVec, `u:${tok}`, 1.0, 0x2222);
    }

    // 4. Token bigrams (from primary stemmed words)
    for (let i = 0; i + 1 < subwordWords.length; i++) {
      const bigram = `b:${subwordWords[i]}_${subwordWords[i + 1]}`;
      addSignedFeature(biVec, bigram, 1.0, 0x3333);
    }

    // 5. Signed character 3-gram & 4-gram subword projections
    for (const word of subwordWords) {
      if (word.length < 3) continue;
      const padded = `<${word}>`;
      for (let i = 0; i <= padded.length - 3; i++) {
        addSignedFeature(charVec, `c3:${padded.slice(i, i + 3)}`, 1.0, 0x4444);
      }
      if (padded.length >= 4) {
        for (let i = 0; i <= padded.length - 4; i++) {
          addSignedFeature(charVec, `c4:${padded.slice(i, i + 4)}`, 0.9, 0x5555);
        }
      }
    }

    const normAnchor = l2Normalize(anchorVec);
    const normUni = l2Normalize(uniVec);
    const normBi = l2Normalize(biVec);
    const normChar = l2Normalize(charVec);

    const combined = new Float32Array(EMBEDDING_DIMENSION);
    const wAnchor = 1.4;
    const wUni = 1.0;
    const wBi = 0.5;
    const wChar = 0.7;

    for (let i = 0; i < EMBEDDING_DIMENSION; i++) {
      combined[i] =
        wAnchor * normAnchor[i] +
        wUni * normUni[i] +
        wBi * normBi[i] +
        wChar * normChar[i];
    }

    return l2Normalize(combined);
  }

  async embed(text: string): Promise<number[]> {
    return this.embedSync(text);
  }

  async embedBatch(
    texts: string[],
    signal?: AbortSignal,
    onVector?: (i: number, vector: number[]) => void,
  ): Promise<number[][]> {
    const vectors = [];
    for (let i = 0; i < texts.length; i++) {
      if (i && i % 128 === 0 && typeof window !== "undefined") {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      signal?.throwIfAborted();
      vectors.push(this.embedSync(texts[i]));
      onVector?.(i, vectors[i]);
    }
    return vectors;
  }
}

/** Cached and worker vectors must have a finite unit norm. The lexical
 * fallback can also produce a zero vector for text without any features. */
export function validVector(value: unknown, allowZero = false): value is number[] {
  if (!Array.isArray(value) || value.length !== EMBEDDING_DIMENSION) return false;
  let squaredNorm = 0;
  for (const x of value) {
    if (!Number.isFinite(x)) return false;
    squaredNorm += x * x;
  }
  return (allowZero && squaredNorm === 0) || Math.abs(squaredNorm - 1) < 0.001;
}

interface PendingWorkerRequest {
  resolve: (vectors: unknown) => void;
  reject: (reason: Error) => void;
}

const STARTUP_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;

/** Shared local ONNX worker. A failure during indexing downgrades the whole
 * backend. Failed or cancelled queries cannot rewrite the existing index. */
export class WebWorkerEmbedder {
  private readonly requestedModelId: EmbeddingModelId;
  private readonly fallback: LocalHybridEmbedder;
  private worker: Worker | null = null;
  private ready = false;
  private fallenBack: boolean;
  private initPromise: Promise<boolean> | null = null;
  private finishStartup?: (ready: boolean) => void;
  private nextRequestId = 1;
  private pending = new Map<number, PendingWorkerRequest>();
  private failures = new Set<() => void>();

  // A permanent transport loss invalidates any neural index in a mounted
  // Space. An individual query rejection or cancellation does not.
  onBackendFailure(listener: () => void) {
    this.failures.add(listener);
    return () => { this.failures.delete(listener); };
  }

  constructor(
    modelId: EmbeddingModelId = "Xenova/all-MiniLM-L6-v2",
    fallback: LocalHybridEmbedder = new LocalHybridEmbedder(),
  ) {
    this.requestedModelId = modelId;
    this.fallback = fallback;
    this.fallenBack = isLocalModel(modelId) || typeof Worker === "undefined";
  }

  get activeModelRevision(): string {
    return this.ready ? this.requestedModelId : this.fallback.modelRevision;
  }

  get backend(): "transformers-wasm" | "local-hybrid" {
    return this.ready ? "transformers-wasm" : "local-hybrid";
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  async ensureInitialized(): Promise<boolean> {
    if (this.fallenBack) return false;
    if (this.ready) return true;
    return this.initPromise ??= this.startWorker();
  }

  private startWorker(): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.terminate(), STARTUP_TIMEOUT_MS);
      this.finishStartup = (ready) => {
        clearTimeout(timer);
        this.finishStartup = undefined;
        this.ready = ready;
        resolve(ready);
      };
      try {
        const worker = new Worker(new URL("./embeddingWorker.ts", import.meta.url), { type: "module" });
        this.worker = worker;
        worker.onmessage = (event: MessageEvent) => {
          const msg = event.data;
          if (!msg || this.worker !== worker) return;
          if (msg.type === "ready" && msg.modelId === this.requestedModelId) {
            this.finishStartup?.(true);
          } else if (msg.type === "unavailable" || msg.type === "ready") {
            this.terminate();
          } else if (msg.type === "result") {
            this.pending.get(msg.id)?.resolve(msg.vectors);
          } else if (msg.type === "error") {
            this.pending.get(msg.id)?.reject(new Error("Local embedding failed"));
          }
        };
        worker.onerror = worker.onmessageerror = () => this.terminate();
        worker.postMessage({ type: "init", modelId: this.requestedModelId });
      } catch {
        this.terminate();
      }
    });
  }

  async embed(text: string): Promise<number[]> {
    const [vector] = await this.embedBatch([text]);
    return vector;
  }

  async embedBatch(
    texts: string[],
    signal?: AbortSignal,
    onVector?: (i: number, vector: number[]) => void,
  ): Promise<number[][]> {
    if (!texts.length) return [];
    if (!(await this.ensureInitialized())) return this.fallback.embedBatch(texts, signal, onVector);

    // The q8 model pads a batch to its longest entry and its dynamic
    // quantization can depend on the other rows. Single inputs give stable
    // incremental vectors and let a new search or Space interrupt the queue.
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i++) {
      signal?.throwIfAborted();
      try {
        const [vector] = await this.requestVectors([texts[i]], signal);
        vectors.push(vector);
      } catch {
        signal?.throwIfAborted();
        this.terminate();
        return this.fallback.embedBatch(texts, signal, onVector);
      }
      onVector?.(i, vectors[i]);
    }
    return vectors;
  }

  async embedQuery(text: string, signal?: AbortSignal): Promise<number[]> {
    if (this.fallenBack) return this.fallback.embed(text);
    if (!this.ready) throw new Error("Model is not ready");
    const [vector] = await this.requestVectors([text], signal);
    return vector;
  }

  private requestVectors(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    const worker = this.worker;
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      if (!worker || !this.ready) return reject(new Error("Embedding worker is unavailable"));
      const abort = () => fail(new Error("Embedding request cancelled"));
      const timer = setTimeout(() => {
        fail(new Error("Embedding worker timed out"));
        if (worker === this.worker) this.terminate();
      }, REQUEST_TIMEOUT_MS);
      const cleanup = () => {
        clearTimeout(timer);
        this.pending.delete(id);
        signal?.removeEventListener("abort", abort);
      };
      const fail = (error: Error) => {
        cleanup();
        reject(error);
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: (vectors) => {
          cleanup();
          if (!Array.isArray(vectors) || vectors.length !== texts.length ||
              !vectors.every((vector) => validVector(vector))) {
            reject(new Error("Invalid embedding worker output"));
          } else {
            resolve(vectors);
          }
        },
        reject: fail,
      });
      try {
        worker.postMessage({ type: "embedBatch", id, texts });
      } catch {
        fail(new Error("Could not post embedding request"));
        if (worker === this.worker) this.terminate();
      }
    });
  }

  terminate(): void {
    const wasReady = this.ready;
    this.fallenBack = true;
    this.ready = false;
    this.finishStartup?.(false);
    const worker = this.worker;
    this.worker = null;
    worker?.terminate();
    for (const request of this.pending.values()) {
      request.reject(new Error("Embedding worker terminated"));
    }
    if (wasReady) for (const listener of this.failures) listener();
  }
}
