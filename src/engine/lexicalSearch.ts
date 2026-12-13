import type { AtomicNote } from "./types.ts";

const COMMON_WORDS = new Set(
  "a an the and or of to as on in for at from is was are were my our be with how do does what did when can i".split(" "),
);
const CJK = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function searchText(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function tokens(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (term: string) => counts.set(term, (counts.get(term) ?? 0) + 1);
  for (const [word] of text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    if (COMMON_WORDS.has(word)) continue;
    if (CJK.test(word)) {
      // A phrase inside unspaced Chinese or a Korean word with a particle
      // should share terms with a shorter query. Never split a surrogate pair.
      const chars = Array.from(word);
      if (chars.length === 1) add(word);
      for (let i = 1; i < chars.length; i++) add(chars[i - 1] + chars[i]);
    } else {
      add(word);
    }
  }
  return counts;
}

function prepare(note: AtomicNote) {
  const body = searchText(note.text);
  const markdown = note.markdown && note.markdown !== note.text ? searchText(note.markdown) : "";
  // A visible phrase can cross a wikilink's brackets or alias separator.
  // Keep the underlying target searchable and count each token only once.
  const visible = note.previewText && note.previewText !== note.text ? searchText(note.previewText) : body;
  const terms = tokens(body);
  const length = [...terms.values()].reduce((n, count) => n + count, 0);
  return { source: note.text, raw: note.markdown, preview: note.previewText, body, markdown, visible, terms, length };
}

type SearchDocument = ReturnType<typeof prepare>;

// In-memory text features belong only to a live note. Storage replaces edited
// note objects, so an edit invalidates its own entry without rescanning others.
const documents = new WeakMap<AtomicNote, SearchDocument>();

function documentFor(note: AtomicNote) {
  let doc = documents.get(note);
  if (!doc || doc.source !== note.text || doc.raw !== note.markdown || doc.preview !== note.previewText) {
    doc = prepare(note);
    documents.set(note, doc);
  }
  return doc;
}

function codeLike(key: string) {
  return key.length >= 4 && /^[\p{L}\p{M}\d_@:./#-]+$/u.test(key) &&
    /\d/.test(key) && /[\p{L}_@:#-]/u.test(key);
}

function hasPhrase(body: string, query: string, code: boolean) {
  let index = body.indexOf(query);
  if (index < 0) return false;
  if (!code && CJK.test(query)) return true;
  // Surrounding prose may touch an ID directly in Chinese and Korean.
  // The numeric part must still match, e.g. 課題-12 versus 課題-123.
  const word = (ch: string) => /[\p{L}\p{N}]/u.test(ch) && (!code || !CJK.test(ch));
  while (index >= 0) {
    const start = index === 0 || !word(query[0]) || !word(body[index - 1]);
    const end = index + query.length;
    if (start && (end === body.length || !word(query.at(-1)!) || !word(body[end]))) {
      // A separator inside a longer code is part of the token. Punctuation
      // followed by a space or end of text can still end a sentence.
      const joined = code && (
        (index >= 2 && /[-_.]/.test(body[index - 1]) && word(body[index - 2])) ||
        (end + 1 < body.length && /[-_.]/.test(body[end]) && word(body[end + 1]))
      );
      if (!joined) return true;
    }
    index = body.indexOf(query, index + 1);
  }
  return false;
}

function containsPhrase({ body, markdown, visible }: SearchDocument, key: string, code = false) {
  return hasPhrase(body, key, code) || hasPhrase(markdown, key, code) || (visible !== body && hasPhrase(visible, key, code));
}

// A code-like query often means "find this exact record". Phrase hits
// always lead the ranked list, so inspecting the first result suffices.
export function missingIdentifier(query: string, first: AtomicNote) {
  const key = searchText(query);
  return codeLike(key) && !containsPhrase(documentFor(first), key, true);
}

/** For navigation only, after ranking. Never promote "ham" in "Hammock"
 * over a complete word elsewhere. Keep ambiguous starts in relevance order. */
export function interruptedTitle(query: string, hits: readonly { note: AtomicNote }[]) {
  const key = searchText(query);
  if (codeLike(key) || CJK.test(key) || !/[\p{L}\p{N}]$/u.test(key) ||
    (key.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3) return;
  let candidate: AtomicNote | undefined;
  for (const { note } of hits) {
    const doc = documentFor(note);
    if (containsPhrase(doc, key)) return;
    if (!doc.visible.startsWith(key)) continue;
    // Search text can span paragraphs or contain a hidden wikilink ID.
    const title = searchText((note.previewText || note.text).split(/\r?\n/, 1)[0]);
    if (!title.startsWith(key) || !/^[\p{L}\p{M}\p{N}]/u.test(title.slice(key.length))) continue;
    if (candidate) return;
    candidate = note;
  }
  return candidate;
}

/** BM25 signals are scoped to the requested notes. No query enters the cache. */
function lexicalSignals(query: string, notes: readonly AtomicNote[]) {
  const text = searchText(query);
  const code = codeLike(text);
  const docs = notes.map(documentFor);
  const length = docs.reduce((sum, doc) => sum + doc.length, 0);
  const avg = length / docs.length || 1;
  const terms = [...tokens(text.slice(0, 2048)).keys()].map((term) => {
    const df = docs.reduce((count, doc) => count + Number(doc.terms.has(term)), 0);
    return { term, weight: Math.log(1 + (docs.length - df + 0.5) / (df + 0.5)) };
  });
  const max = terms.reduce((sum, term) => sum + term.weight, 0) || 1;
  return docs.map(doc => {
    const { body, markdown, visible, terms: counts, length } = doc;
    const lengthPenalty = 1.2 * (0.65 + 0.35 * length / avg);
    let score = 0, coverage = 0;
    for (const { term, weight } of terms) {
      const frequency = counts.get(term) ?? 0;
      if (!frequency) continue;
      score += weight * (2.2 * frequency / (frequency + lengthPenalty));
      coverage += weight;
    }
    const exact = body === text || markdown === text || visible === text;
    const phrase = exact || containsPhrase(doc, text, code);
    return { exact, phrase, bm25: score / max, coverage: coverage / max };
  });
}

// A direct phrase outranks an accidental near-identical embedding (particularly
// for scripts the English tokenizer cannot distinguish). Otherwise blend a
// modest lexical contribution into cosine, preserving pure paraphrase results
// when no content terms match. Relevance is query-relative, not a probability.
export function rankByRelevance(
  query: string,
  notes: readonly AtomicNote[],
  cosine: (note: AtomicNote) => number,
) {
  if (!query.trim() || !notes.length) return [];
  const signals = lexicalSignals(query, notes);
  const hasLiteral = signals.some((match) => match.phrase);
  return notes.map((note, i) => {
    const { exact, phrase, bm25, coverage } = signals[i];
    const raw = cosine(note);
    const boost = 0.25 * coverage + 0.15 * bm25;
    const blended = raw + (1 - raw) * boost;
    const score = exact ? 1
      : phrase ? 0.8 + 0.2 * Math.max(0, raw)
      : hasLiteral ? 0.8 * blended
      : blended;
    return { note, score, exact, phrase };
  }).sort((a, b) =>
    b.score - a.score || Number(b.exact) - Number(a.exact) ||
    Number(b.phrase) - Number(a.phrase) || a.note.id.localeCompare(b.note.id),
  ).map(({ note, score }) => ({ note, score }));
}
