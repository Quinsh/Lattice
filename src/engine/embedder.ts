import type { AtomicNote, EmbeddingModelId } from "./types.ts";

export const EMBEDDING_DIMENSION = 384;

export const MODEL_CALIBRATION_PROFILES: Record<
  EmbeddingModelId,
  { threshold: number; label: string }
> = {
  "local-hybrid-v1": {
    threshold: 0.34,
    label: "Local Hybrid 384-D (Air-Gapped)",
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
  return normalizeInput(note.text || note.markdown || "");
}

export function normalizeInput(raw: string): string {
  const cleaned = raw
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^\s*\[[ xX]\]\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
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
  if (IRREGULAR_STEMS[lower]) {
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
  const sign1 = (h1 & 1) === 0 ? 1 : -1;
  const idx2 = h2 % EMBEDDING_DIMENSION;
  const sign2 = (h2 & 1) === 0 ? 1 : -1;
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

const EMAIL_TOKEN_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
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
  readonly modelRevision = "local-hybrid-v1";
  readonly backend = "local-hybrid" as const;

  embedSync(text: string): number[] {
    const normalized = text.trim();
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
      .split(/[^a-z0-9#]+/)
      .filter(Boolean);

    const stemmedTokens: string[] = [];
    const subwordWords: string[] = [];
    for (const raw of rawWords) {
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

  async embedBatch(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.embedSync(t));
  }
}

interface PendingWorkerRequest {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

/**
 * Optional browser / Tauri Web Worker embedder wrapper for local ONNX inference
 * (`@huggingface/transformers`). Checks `typeof Worker !== "undefined"` safely
 * and falls back silently to `LocalHybridEmbedder` if workers, ONNX runtime, or
 * local `/models/` assets are unavailable.
 */
export class WebWorkerEmbedder {
  private readonly requestedModelId: EmbeddingModelId;
  private readonly fallback: LocalHybridEmbedder;
  private worker: Worker | null = null;
  private ready = false;
  private fallenBack = false;
  private initPromise: Promise<boolean> | null = null;
  private nextRequestId = 1;
  private pending = new Map<number, PendingWorkerRequest>();

  constructor(
    modelId: EmbeddingModelId = "Xenova/bge-small-en-v1.5",
    fallback: LocalHybridEmbedder = new LocalHybridEmbedder(),
  ) {
    this.requestedModelId = modelId;
    this.fallback = fallback;
    if (modelId === "local-hybrid-v1" || typeof Worker === "undefined") {
      this.fallenBack = true;
    }
  }

  get activeModelRevision(): string {
    return this.ready && !this.fallenBack
      ? this.requestedModelId
      : this.fallback.modelRevision;
  }

  get backend(): "transformers-wasm" | "local-hybrid" {
    return this.ready && !this.fallenBack
      ? "transformers-wasm"
      : "local-hybrid";
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  async ensureInitialized(): Promise<boolean> {
    if (this.fallenBack) return false;
    if (this.ready) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.startWorker();
    return this.initPromise;
  }

  private async startWorker(): Promise<boolean> {
    if (typeof Worker === "undefined") {
      this.fallenBack = true;
      return false;
    }

    try {
      const worker = new Worker(
        new URL("./embeddingWorker.ts", import.meta.url),
        { type: "module" },
      );
      this.worker = worker;

      const initialized = await new Promise<boolean>((resolve) => {
        const timeout = setTimeout(() => {
          resolve(false);
        }, 5000);

        worker.onmessage = (event: MessageEvent) => {
          const msg = event.data;
          if (!msg || typeof msg !== "object") return;

          if (msg.type === "ready") {
            clearTimeout(timeout);
            this.ready = true;
            resolve(true);
            return;
          }
          if (msg.type === "unavailable") {
            clearTimeout(timeout);
            resolve(false);
            return;
          }
          if (msg.type === "result" && typeof msg.id === "number") {
            const req = this.pending.get(msg.id);
            if (req) {
              this.pending.delete(msg.id);
              req.resolve(msg.vectors);
            }
            return;
          }
          if (msg.type === "error" && typeof msg.id === "number") {
            const req = this.pending.get(msg.id);
            if (req) {
              this.pending.delete(msg.id);
              req.reject(new Error(String(msg.error || "Worker error")));
            }
          }
        };

        worker.onerror = () => {
          clearTimeout(timeout);
          this.rejectAllPending(new Error("Embedding worker failed"));
          resolve(false);
        };

        worker.postMessage({
          type: "init",
          modelId: this.requestedModelId,
        });
      });

      if (!initialized) {
        this.fallenBack = true;
        this.terminate();
        return false;
      }
      return true;
    } catch {
      this.fallenBack = true;
      this.terminate();
      return false;
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [, req] of this.pending) {
      req.reject(err);
    }
    this.pending.clear();
  }

  async embed(text: string): Promise<number[]> {
    const [vec] = await this.embedBatch([text]);
    return vec;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const ok = await this.ensureInitialized();
    if (!ok || !this.worker || this.fallenBack) {
      return this.fallback.embedBatch(texts);
    }

    try {
      return await this.requestVectors(texts);
    } catch {
      this.fallenBack = true;
      this.terminate();
      return this.fallback.embedBatch(texts);
    }
  }

  // Search uses the already indexed model. A query failure must never switch
  // the embedding backend or invalidate the vectors used by the canvas.
  async embedQuery(text: string): Promise<number[]> {
    if (this.fallenBack) return this.fallback.embed(text);
    if (!this.ready) throw new Error("Model is not ready");
    const [vector] = await this.requestVectors([text]);
    return vector;
  }

  private requestVectors(texts: string[]): Promise<number[][]> {
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (vectors) => resolve(vectors as number[][]),
        reject,
      });
      try {
        this.worker!.postMessage({ type: "embedBatch", id, texts });
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  terminate(): void {
    this.ready = false;
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore termination cleanup errors.
      }
      this.worker = null;
    }
    this.rejectAllPending(new Error("Embedding worker terminated"));
  }
}
