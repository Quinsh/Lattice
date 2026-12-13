// Bundled by the installed Vite version. "$src" points to the revision under test.
import { LatticeSemanticEngine } from "$src/engine/semanticEngine.ts";
import { parse } from "$src/storage.ts";

globalThis.measureLattice = async function ({ docs, queries, modelId, details }) {
  const files = Object.fromEntries(docs.map((markdown, index) => [
    `2026-01-${11 + Math.floor(index / 8)}@${100 + index}`, markdown,
  ]));
  const notes = parse(files).map((note, index) => ({ ...note, captureOrder: index + 1 }));
  const ids = new Map(Object.keys(files).map((id, i) => [id, i]));
  if (notes.length !== docs.length || notes.some((n) => !ids.has(n.id))) {
    throw new Error("Corpus did not round-trip through storage.parse");
  }

  const duration = async (fn) => {
    const start = performance.now();
    const value = await fn();
    return [performance.now() - start, value];
  };
  const expectedBackend = modelId === "local-hybrid-v1" ? "local-hybrid" : "transformers-wasm";
  const engine = new LatticeSemanticEngine({ modelId });
  const [indexMs, graph] = await duration(() => engine.processNotes(notes));
  if (graph.backend !== expectedBackend) {
    throw new Error(`Expected ${expectedBackend}, got ${graph.backend}. Verify bundled local model and WASM assets.`);
  }

  const [serializeMs, serialized] = await duration(() => JSON.stringify(engine.exportCache()));
  const cache = JSON.parse(serialized);
  const entries = Object.values(cache.entries);
  if (entries.length !== notes.length || entries.some((entry) =>
    entry.vector.length !== 384 || entry.vector.some((v) => !Number.isFinite(v)))) {
    throw new Error("Invalid embedding cache");
  }

  const rankings = [], queryMs = [], scores = [];
  for (const q of queries) {
    const [ms, hits] = await duration(() => engine.searchNotes(q, notes));
    if (hits.some((h) => !ids.has(h.note.id) || !Number.isFinite(h.score))) {
      throw new Error("Invalid search result");
    }
    queryMs.push(ms);
    rankings.push(hits.map(({ note }) => ids.get(note.id)));
    if (details) scores.push(hits.map(({ score }) => score));
  }

  const [warmMs] = await duration(async () => {
    engine.loadCache(cache);
    await engine.processNotes(notes);
  });
  const [editMs] = await duration(() => engine.processNotes([
    { ...notes[0], text: notes[0].text + " Revisit tomorrow." }, ...notes.slice(1),
  ]));
  const [rebuildMs, rebuilt] = await duration(() => engine.rebuildCache(notes));
  if (rebuilt.backend !== expectedBackend) throw new Error("Backend changed during the test");
  // Keep the index live while the harness samples the main renderer heap after GC.
  globalThis.benchmarkEngine = engine;
  return {
    backend: graph.backend,
    revision: cache.modelRevision,
    edges: graph.edges.map((e) => [ids.get(e.source), ids.get(e.target)]),
    rankings,
    timing: { indexMs, queryMs, warmMs, editMs, rebuildMs, serializeMs },
    cacheBytes: new TextEncoder().encode(serialized).length,
    zeroVectors: entries.filter((e) => !e.vector.some(Boolean)).length,
    details: details ? { notes, scores } : undefined,
  };
};
