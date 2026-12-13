import assert from "node:assert/strict";
import { it } from "node:test";
import { cosineSimilarity, LocalHybridEmbedder } from "../src/engine/embedder.ts";
import { LatticeSemanticEngine } from "../src/engine/semanticEngine.ts";
import type { AtomicNote } from "../src/engine/types.ts";

function note(id: string, text: string): AtomicNote {
  return { id, text, date: "2026-12-11", isTask: false, isCompleted: false };
}

it("retains pure cosine for paraphrases with no lexical overlap and never modifies notes, graph, pins or cache", async () => {
  const engine = new LatticeSemanticEngine();
  const notes = [
    note("a", "Buy coffee filters"),
    note("b", "Draft an outreach email"),
    { ...note("c", "Book Boston train"), pinned: true, position: { x: 44, y: 71 } },
  ];
  const graph = await engine.processNotes(notes);
  const before = structuredClone({ graph, notes, cache: engine.exportCache() });
  const query = "Write coldmail";
  const hits = await engine.searchNotes(query, notes);
  assert.equal(hits[0].note.id, "b");
  assert.equal(hits.length, notes.length);
  const vector = new LocalHybridEmbedder().embedSync(query);
  for (const [index, hit] of hits.entries()) {
    const entry = before.cache.entries[hit.note.id];
    assert.equal(hit.score, cosineSimilarity(vector, entry.vector));
    if (index > 0) assert.ok(hits[index - 1].score >= hit.score);
  }
  assert.deepEqual({ graph, notes, cache: engine.exportCache() }, before);
});

it("scopes results to the supplied notes and discards canceled searches", async () => {
  const engine = new LatticeSemanticEngine();
  const notes = [note("a", "coffee"), note("b", "tea"), note("c", "coffee")];
  await engine.processNotes(notes);
  const before = engine.exportCache();
  const hits = await engine.searchNotes("coffee", [notes[2], notes[0]]);
  assert.deepEqual(hits.map((hit) => hit.note.id), ["a", "c"]);
  assert.ok(hits.every((hit) => hit.score > 0.999));
  assert.deepEqual(await engine.searchNotes("   ", notes), []);
  assert.deepEqual(await engine.searchNotes("coffee", []), []);
  const controller = new AbortController();
  const pending = engine.searchNotes("coffee", notes, controller.signal);
  controller.abort();
  assert.deepEqual(await pending, []);
  assert.deepEqual(engine.exportCache(), before);
});
