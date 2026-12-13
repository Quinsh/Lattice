import cases from "./cases.json";
import { parse } from "../../src/storage.ts";
import { WebWorkerEmbedder, normalizeInput, cosineSimilarity, LOCAL_REVISION, prepareModelInput } from "../../src/engine/embedder.ts";
import { LatticeSemanticEngine } from "../../src/engine/semanticEngine.ts";
import { rankByRelevance } from "../../src/engine/lexicalSearch.ts";
import { createContextIndex } from "../../src/engine/contextScorer.ts";

const notes = cases.flatMap(c => [c, ...c.others]);
const linked = new Set(cases.filter(c => c.others.some(o => o.linked)).map(c => c.id));
const pair = (a, b) => [a, b].sort().join("/");
const expected = cases.flatMap(c => c.others.filter(o => o.linked).map(o => pair(c.id, o.id))).sort();
const keys = new Map(cases.map(c => [c.id, c.key]));
const queries = cases.flatMap(c => c.queries.map(q => ({ id: c.id, q })));
function check(condition, message) {
  if (!condition) throw Error(message);
}
function corpus(mode) {
  const result = parse(Object.fromEntries(notes.map(({ id, body }) => [id,
    mode === "title" ? body.replace(/\[\[[^|\]]+\|([^\]]+)\]\]/g, "[[$1]]") : body,
  ])));
  check(result.length === notes.length, "Missing notes");
  if (mode !== "title") for (const { id, body } of notes) {
    const note = result.find(n => n.id === id);
    check(note.markdown === body, "Source changed");
    for (const m of body.matchAll(/\[\[([^|]+)\|([^\]]+)\]\]/g)) {
      check(note.text.includes(m[1]) && note.previewText.includes(m[2]) && !note.previewText.includes(m[1]), "Invalid fixture");
      check(rankByRelevance(m[1], result, () => 0)[0].note.id === id, "ID search failed");
    }
  }
  // Reconstruct the previous model input and script guard. Search still sees
  // the complete ID, original Markdown, visible aliases and unchanged titles.
  if (mode === "raw") for (const note of result) delete note.embeddingText;
  for (const note of result) {
    const text = mode === "alias" && linked.has(note.id) ? note.previewText : note.text;
    check(prepareModelInput(note) === normalizeInput(text), "Wrong input for " + mode);
  }
  return result;
}
function summary(rows, field) {
  const ranks = rows.map(r => r[field]);
  return { n: ranks.length, top1: ranks.filter(r => r === 1).length, hit3: ranks.filter(r => r <= 3).length,
    mrr: +(ranks.reduce((sum, r) => sum + 1/r, 0) / ranks.length).toFixed(4) };
}
function diagnostics(docs, edges) {
  const byKind = kind => edges.filter(e => e.evidence.kind === kind);
  const explicit = byKind("wikilink").map(e => pair(e.source, e.target)).sort();
  check(JSON.stringify(explicit) === JSON.stringify(expected), "Wrong explicit links");
  const sources = byKind("embedding").filter(e => linked.has(e.source) && linked.has(e.target));
  const index = createContextIndex(docs);
  const inferred = [];
  for (let i = 0; i < docs.length; i++) for (let j = 0; j < i; j++) {
    const evidence = index.pair(i, j).evidence;
    if (evidence && evidence.kind !== "wikilink") inferred.push([i, j, evidence.label]);
  }
  const zh = ["train-zh", "food-zh"].map(key => docs.findIndex(n => keys.get(n.id) === key));
  return { explicit: explicit.length, inferred, shared: byKind("shared-reference").length, recipient: byKind("recipient-context").length,
    chineseAllowed: index.allowsText(...zh), crossTaskEdges: sources.length,
    pairs: sources.map(e => [keys.get(e.source), keys.get(e.target), e.rawCosine]) };
}
window.measure = async () => {
  const output = [];
  for (const modelId of ["Xenova/all-MiniLM-L6-v2", LOCAL_REVISION]) {
    const worker = new WebWorkerEmbedder(modelId);
    await worker.ensureInitialized();
    check(worker.activeModelRevision === modelId, "Unexpected backend");
    const vectors = [];
    for (const { q } of queries) vectors.push(await worker.embedQuery(normalizeInput(q)));
    for (const mode of ["title", "raw", "alias"]) {
      const docs = corpus(mode);
      const engine = new LatticeSemanticEngine({ modelId, deferLayout: true }, null, worker);
      const { edges } = await engine.processNotes(docs);
      const { entries } = engine.exportCache();
      let exactIDs = 0;
      if (mode !== "title") for (const c of cases) for (const destination of c.others) {
        if (!destination.linked) continue;
        const hits = await engine.searchNotes(destination.id, docs);
        check(hits[0].note.id === c.id, "Missing source for ID " + destination.id);
        exactIDs++;
      }
      const ranks = [];
      for (const [i, { id, q }] of queries.entries()) {
        const cos = n => cosineSimilarity(vectors[i], entries[n.id].vector);
        const hits = await engine.searchNotes(q, docs);
        check(hits.length === docs.length, "Incomplete search");
        const cosine = docs.slice().sort((a, b) => cos(b) - cos(a) || a.id.localeCompare(b.id));
        ranks.push({ key: keys.get(id), query: q, linked: linked.has(id), rank: 1 + hits.findIndex(h => h.note.id === id),
          cosine: 1 + cosine.findIndex(n => n.id === id) });
      }
      const group = active => ranks.filter(r => r.linked === active);
      check(worker.activeModelRevision === modelId && engine.getStatus().modelRevision === modelId, "Backend changed");
      output.push({ modelId, backend: worker.backend, mode, exactIDs, search: summary(group(true), "rank"),
        cosine: summary(group(true), "cosine"), controls: summary(group(false), "rank"), graph: diagnostics(docs, edges), ranks });
    }
  }
  return output;
};
