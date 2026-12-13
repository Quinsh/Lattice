import assert from "node:assert/strict";
import { it } from "node:test";
import { createContextIndex } from "../src/engine/contextScorer.ts";
import { cosineSimilarity, EMBEDDING_DIMENSION, l2Normalize } from "../src/engine/embedder.ts";
import type { EmbeddingIndex } from "../src/engine/embeddingIndex.ts";
import { scoreGraph } from "../src/engine/graphScorer.ts";
import type { AtomicNote, SemanticEngineConfig } from "../src/engine/types.ts";

function note(i: number, text = "Sample " + i): AtomicNote {
  return {
    id: "n" + i.toString().padStart(4, "0"), date: "2026-01-01", text, captureOrder: i,
    isTask: false, isCompleted: false,
  };
}
const config: SemanticEngineConfig = {
  modelId: "local-hybrid-v2", enableContextRules: false, maxNominationsPerNote: 3,
};

function fixture(count: number) {
  const notes = Array.from({ length: count }, (_, i) => note(i));
  let seed = 38;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32 - 0.3;
  }
  const vectors = notes.map((_, i) =>
    l2Normalize(Array.from({ length: EMBEDDING_DIMENSION }, (_, k) => {
      if (i === 0) return 0;
      return i % 3 === 0 && k % 4 ? 0 : random();
    })),
  );
  const index: EmbeddingIndex = {
    revision: config.modelId,
    entries: new Map(notes.map(({ id }, i) => [id, {
      vector: vectors[i], updatedAt: 0, contentHash: id,
    }])),
  };
  return { notes, vectors, index };
}

it("keeps scalar cosine order and full precision across short final blocks and ties", async () => {
  const { notes, vectors, index } = fixture(1031);
  // Two identical competitors on opposite sides of the block boundary.
  for (const i of [4, 1024]) {
    vectors[i] = [...vectors[1]];
    index.entries.get(notes[i].id)!.vector = vectors[i];
  }
  const threshold = 0.1;
  const graph = await scoreGraph(notes, index, threshold, config, { includePins: true });
  for (const i of [0, 1, 3, 4, 178, 1022, 1023, 1024, 1027, 1030]) {
    const expected = notes.flatMap(({ id }, j) => {
      const rawCosine = cosineSimilarity(vectors[i], vectors[j]);
      const similarity = (rawCosine - threshold) / (1 - threshold);
      return i !== j && similarity >= 0.1 ? [{ id, similarity, rawCosine }] : [];
    }).sort((a, b) => b.similarity - a.similarity || a.id.localeCompare(b.id));
    const nominees = graph.memo!.nominations[i].map(({ other, pair }) => ({
      id: notes[other].id, similarity: pair.attraction, rawCosine: pair.raw,
    }));
    assert.deepEqual(nominees, expected.slice(0, 3), notes[i].id);
    assert.deepEqual(graph.pinCandidates.get(notes[i].id) ?? [], expected, notes[i].id);
  }

  // A partial rebuild has dirty candidates before and after each edited row.
  const next = notes.map((n, i) => i % 15 === 10 ? { ...n, text: "Edited " + i } : n);
  for (const [i, n] of next.entries()) {
    if (n !== notes[i]) index.entries.get(n.id)!.vector = [...vectors[(i + 1) % notes.length]];
  }
  const updated = await scoreGraph(next, index, threshold, config, { includePins: true, previous: graph.memo });
  const fresh = await scoreGraph(next, index, threshold, config, { includePins: true });
  assert.deepEqual(updated.memo!.nominations, fresh.memo!.nominations);
  assert.deepEqual(updated.edges, fresh.edges);
});

it("reuses text analysis without carrying old IDs, capture order, tags or link resolution", () => {
  const notes = [
    note(1, "Email the registrar"), note(2, "team@example.org"), note(3, "Read [[Atlas]]"),
    note(4, "Atlas"), note(5, "안녕 #tag"), note(6, "你好 #tag"),
  ];
  const prior = createContextIndex(notes);
  const next = [
    notes[0], { ...notes[1], captureOrder: 40 }, { ...notes[2], id: "new" }, notes[3],
    note(5, "臺北 #tag"), notes[5], note(7, "Travel #tag"),
  ];
  const updated = createContextIndex(next, prior.facts);
  const fresh = createContextIndex(next);
  assert.equal(updated.pair(0, 1).score, 0.5616);
  assert.equal(updated.pair(2, 3).evidence?.kind, "wikilink");
  assert.equal(updated.pair(4, 5).score, 0.15);
  for (let i = 0; i < next.length; i++) for (let j = i + 1; j < next.length; j++) {
    assert.equal(updated.allowsText(i, j), fresh.allowsText(i, j));
    assert.deepEqual(updated.pair(i, j), fresh.pair(i, j));
  }
  const ambiguous = createContextIndex([...next, note(8, "Atlas")], updated.facts);
  assert.notEqual(ambiguous.pair(2, 3).evidence?.kind, "wikilink");
});

it("checks cancellation when input gets a turn between blocks", async t => {
  const { notes, index } = fixture(400);
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let now = 0;
  t.mock.method(performance, "now", () => now += 8);
  const controller = new AbortController();
  const pending = scoreGraph(notes, index, 0.26, config, { includePins: true, signal: controller.signal });
  queueMicrotask(() => controller.abort());
  await assert.rejects(pending, { name: "AbortError" });
});
