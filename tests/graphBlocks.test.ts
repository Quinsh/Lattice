import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { createContextIndex } from "../src/engine/contextScorer.ts";
import { cosineSimilarity, EMBEDDING_DIMENSION, l2Normalize } from "../src/engine/embedder.ts";
import type { EmbeddingIndex } from "../src/engine/embeddingIndex.ts";
import { scoreGraph } from "../src/engine/graphScorer.ts";
import { resolvePinGravity } from "../src/engine/physics2d.ts";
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

it("rebuilds nominations when the cap shrinks, is disabled, or grows", async () => {
  const { notes, index } = fixture(144);
  let prior = await scoreGraph(notes, index, 0.1, config, { includePins: true });
  for (const cap of [1, 0, 4]) {
    const next = { ...config, maxNominationsPerNote: cap };
    const incremental = await scoreGraph(notes, index, 0.1, next, { includePins: true, previous: prior.memo });
    const fresh = await scoreGraph(notes, index, 0.1, next, { includePins: true });
    assert.notEqual(prior.edges.length, fresh.edges.length);
    assert.deepEqual(incremental.edges, fresh.edges);
    assert.deepEqual(incremental.memo!.nominations, fresh.memo!.nominations);
    prior = incremental;
  }
});

it("retains the old context when the caller replaces a note in the same array", async () => {
  const { notes, index } = fixture(144);
  const context = { ...config, enableContextRules: true };
  const previewText = "Rinse after glazing\n\nPolish beneath base";
  notes[0] = { ...note(0, "Rinse after glazing Polish beneath base"), previewText };
  notes[1] = note(1, "Polish by hand");
  const before = await scoreGraph(notes, index, 1, context, { includePins: true });
  assert.deepEqual(before.edges, []);

  // Only paragraph boundaries changed. The model input and vectors are identical.
  notes[0] = { ...notes[0], previewText: undefined };
  const next = await scoreGraph(notes, index, 1, context, { includePins: true, previous: before.memo });
  const fresh = await scoreGraph(notes, index, 1, context, { includePins: true });
  assert.equal(fresh.edges[0]?.evidence?.kind, "shared-reference");
  assert.deepEqual(next.edges, fresh.edges);
  assert.deepEqual(next.memo!.nominations, fresh.memo!.nominations);
  assert.equal(before.pinCandidates.get(notes[0].id), undefined);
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

function forceBrowserYields(t: TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let now = 0;
  t.mock.method(performance, "now", () => now += 8);
}

it("checks cancellation between graph blocks and during incremental pin refresh", async t => {
  const { notes, index } = fixture(400);
  const graph = await scoreGraph(notes, index, 0.26, config, { includePins: true });
  const pinned = notes.map((n, i) => ({ ...n, pinned: i % 2 === 0 }));
  forceBrowserYields(t);
  // With only a mask change, the incremental graph has no dirty nominations.
  for (const previous of [undefined, graph.memo]) {
    const controller = new AbortController();
    const pending = scoreGraph(pinned, index, 0.26, config, {
      includePins: true, signal: controller.signal, previous,
    });
    queueMicrotask(() => controller.abort());
    await assert.rejects(pending, { name: "AbortError" });
  }
});

it("keeps the membership and winners of a yielding rebuild together during a drag", async t => {
  const { notes, index, vectors } = fixture(192);
  for (const entry of index.entries.values()) entry.vector = vectors[1];
  const options = { ...config, maxNominationsPerNote: 0 };
  notes[1].pinned = true;
  const first = await scoreGraph(notes, index, 0, options, { includePins: true });
  notes[0].pinned = true;
  notes[20].text = "one edited row";
  forceBrowserYields(t);
  const pending = scoreGraph(notes, index, 0, options, { includePins: true, previous: first.memo });
  // The displayed graph sees the new pin while the next graph is still scoring.
  const drag = resolvePinGravity(notes, first.edges, first.pinCandidates);
  const next = await pending;
  const after = resolvePinGravity(notes, next.edges, next.pinCandidates);
  assert.equal(drag.winners.get(notes[2].id)?.pinId, notes[0].id);
  assert.deepEqual(after, drag);
});

it("invalidates graph rows when reference prose changes independently of text similarity", async () => {
  const { notes, index } = fixture(144);
  const context = { ...config, enableContextRules: true };
  notes[0] = note(0, "Walk with Mira");
  notes[1] = note(1, "Ask Mira");
  const before = await scoreGraph(notes, index, 1, context, { includePins: true });
  assert.equal(before.edges[0]?.evidence?.kind, "shared-reference");
  notes[0] = { ...notes[0], contextText: "Walk with" };
  const next = await scoreGraph(notes, index, 1, context, { includePins: true, previous: before.memo });
  const fresh = await scoreGraph(notes, index, 1, context, { includePins: true });
  assert.deepEqual(fresh.edges, []);
  assert.deepEqual(next.edges, fresh.edges);
  assert.deepEqual(next.pinCandidates.get(notes[0].id), fresh.pinCandidates.get(notes[0].id));
  assert.deepEqual(next.memo!.nominations, fresh.memo!.nominations);
});

it("cancels superseded Auto place during a graph slice without changing the Space index", async t => {
  const { LatticeSemanticEngine } = await import("../src/engine/semanticEngine.ts");
  const engine = new LatticeSemanticEngine({ ...config, deferLayout: true });
  const pins = Array.from({length:256}, (_,i) => ({ ...note(i), pinned:true }));
  await engine.processNotes(pins);
  const original = engine.exportCache();
  forceBrowserYields(t);
  const controller = new AbortController();
  const pending = engine.computeKingEdges(pins, controller.signal);
  setTimeout(() => controller.abort(), 0);
  await assert.rejects(pending, { name:"AbortError" });
  assert.deepEqual(engine.exportCache(), original);
  assert.deepEqual(await engine.computeKingEdges(pins.slice(0,3)),
    await engine.computeKingEdges(pins.slice(0,3), new AbortController().signal));
});
