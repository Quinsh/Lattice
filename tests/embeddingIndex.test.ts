import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { LocalHybridEmbedder, WebWorkerEmbedder, hashContent } from "../src/engine/embedder.ts";
import { LatticeSemanticEngine, type AtomicNote, type SemanticCacheFile } from "../src/engine/semanticEngine.ts";

const modelId = "Xenova/all-MiniLM-L6-v2";
const note = (id: string, text: string): AtomicNote => ({
  id, text, date: "2026-01-15", isTask: false, isCompleted: false,
});
const notes = [note("a", "Bottled milk"), note("b", "Call the insurance office")];
const syntheticVector = [1, ...new Array<number>(383).fill(0)];

type Message = { type: string; modelId?: string; id: number; texts: string[] };

function controlledWorker(t: TestContext, autoInit = true) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  const requests: Message[] = [];
  let worker!: FakeWorker;
  class FakeWorker {
    onmessage: ((event: { data: object }) => void) | null = null;
    onerror?: () => void;
    terminated = false;
    constructor() { worker = this; }
    postMessage(message: Message) {
      if (message.type === "init") {
        if (autoInit) this.emit({ type: "ready", modelId: message.modelId });
      } else {
        requests.push(message);
      }
    }
    emit(data: object) { this.onmessage?.({ data }); }
    terminate() { this.terminated = true; }
  }
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: FakeWorker });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "Worker", original);
    else Reflect.deleteProperty(globalThis, "Worker");
  });
  const embedder = new WebWorkerEmbedder(modelId);
  const engine = new LatticeSemanticEngine({ modelId, deferLayout: true }, null, embedder);
  const next = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok(requests.length, "Expected inference request");
    return requests.shift()!;
  };
  const resolve = (request: Message) =>
    worker.emit({ type: "result", id: request.id, vectors: request.texts.map(() => syntheticVector.slice()) });
  return { engine, embedder, requests, next, resolve, worker: () => worker };
}

it("never mixes cached ONNX vectors with fallback vectors after a live backend failure", async (t) => {
  const { engine, next, resolve, worker } = controlledWorker(t);
  const first = engine.processNotes(notes.slice(0, 1));
  resolve(await next());
  assert.equal((await first).backend, "transformers-wasm");
  engine.updateAutoPositions({ a: { x: -15, y: 30 } });
  const before = engine.exportCache();
  const update = engine.processNotes(notes);
  const request = await next();
  assert.deepEqual(request.texts, [notes[1].text]);
  assert.deepEqual(engine.exportCache(), before, "no partial publication");
  worker().emit({ type: "error", id: request.id });
  const graph = await update;
  const cache = engine.exportCache();
  assert.equal(graph.backend, "local-hybrid");
  assert.equal(cache.modelRevision, "local-hybrid-v2");
  assert.ok(worker().terminated);
  const local = new LocalHybridEmbedder();
  for (const n of notes) assert.deepEqual(cache.entries[n.id].vector, local.embedSync(n.text));
  assert.deepEqual(cache.entries.a.autoPosition, { x: -15, y: 30 });
  assert.equal((await engine.searchNotes(notes[1].text, notes))[0].note.id, "b");
});

it("validates worker output and discards a partially completed batch on failure", async (t) => {
  const { engine, next, resolve, worker } = controlledWorker(t);
  const promise = engine.processNotes(notes);
  const request = await next();
  assert.equal(request.texts.length, 1);
  resolve(request);
  const broken = await next();
  worker().emit({ type: "result", id: broken.id, vectors: [[0, 1]] });
  await promise;
  const cached = engine.exportCache();
  assert.equal(cached.modelRevision, "local-hybrid-v2");
  assert.deepEqual(cached.entries.a.vector, new LocalHybridEmbedder().embedSync(notes[0].text));
  assert.equal(engine.getStatus().pendingCount, 0);
});

it("deduplicates identical normalized inputs and never publishes out-of-order edits", async (t) => {
  const { engine, next, resolve, requests } = controlledWorker(t);
  const old = engine.processNotes([notes[0], note("duplicate", notes[0].text)]);
  const oldRequest = await next();
  assert.deepEqual(oldRequest.texts, [notes[0].text]);
  const recent = engine.processNotes([notes[1]]);
  resolve(await next());
  await recent;
  const cache = engine.exportCache();
  resolve(oldRequest);
  assert.equal((await old).nodes.length, 2);
  assert.equal(requests.length, 0);
  assert.deepEqual(engine.exportCache(), cache);
  assert.deepEqual(Object.keys(cache.entries), ["b"]);
});

it("aborts stale indexing and search requests without killing the shared worker", async (t) => {
  const { engine, embedder, next, resolve } = controlledWorker(t);
  const first = engine.processNotes([notes[0]]);
  resolve(await next());
  await first;
  const before = engine.exportCache();
  const cancel = new AbortController();
  const rebuild = engine.rebuildCache(notes, undefined, cancel.signal);
  const stale = await next();
  cancel.abort();
  await assert.rejects(rebuild, { name: "AbortError" });
  resolve(stale);
  assert.deepEqual(engine.exportCache(), before);
  const query = new AbortController();
  const search = engine.searchNotes("milk", [notes[0]], query.signal);
  const request = await next();
  query.abort();
  assert.deepEqual(await search, []);
  resolve(request);
  assert.equal(embedder.pendingCount, 0);
  assert.equal(embedder.backend, "transformers-wasm");
  assert.deepEqual(engine.exportCache(), before);
});

it("releases requests from a stalled worker and handles late startup messages", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { engine, embedder, next, worker } = controlledWorker(t);
  const update = engine.processNotes([notes[0]]);
  const stuck = await next();
  t.mock.timers.tick(30_001);
  assert.equal((await update).backend, "local-hybrid");
  assert.equal(embedder.pendingCount, 0);
  worker().emit({ type: "ready", modelId });
  worker().emit({ type: "result", id: stuck.id, vectors: [syntheticVector] });
  assert.equal(embedder.backend, "local-hybrid");
});

it("can cancel a pending initialization immediately", async (t) => {
  const { embedder, worker } = controlledWorker(t, false);
  const init = embedder.ensureInitialized();
  embedder.terminate();
  assert.equal(await init, false);
  worker().emit({ type: "ready", modelId });
  assert.equal(await embedder.ensureInitialized(), false);
});

it("keeps query failure and filtered Auto place from overwriting a good index", async (t) => {
  const { engine, next, resolve, worker } = controlledWorker(t);
  const first = engine.processNotes(notes);
  resolve(await next());
  resolve(await next());
  await first;
  const cache = engine.exportCache();
  const search = engine.searchNotes("milk", notes);
  worker().emit({ type: "error", id: (await next()).id });
  await assert.rejects(search, /embedding failed/i);
  assert.equal(engine.getStatus().backend, "transformers-wasm");
  const kings = engine.computeKingEdges([notes[0], note("c", "Unrelated")]);
  resolve(await next());
  await kings;
  assert.deepEqual(engine.exportCache(), cache);
});

it("rejects corrupt cache entries, unversioned hashes and nonfinite auto positions", async () => {
  const engine = new LatticeSemanticEngine({ deferLayout: true });
  await engine.processNotes(notes);
  const original = engine.exportCache();
  for (const invalid of [null, [], [NaN, ...syntheticVector.slice(1)], syntheticVector.map(() => 2)]) {
    const cache = structuredClone(original);
    cache.entries.a.vector = invalid as number[];
    cache.entries.b.autoPosition = { x: Infinity, y: NaN };
    engine.loadCache(cache);
    assert.equal(engine.exportCache().entries.a, undefined);
    assert.equal(engine.exportCache().entries.b.autoPosition, undefined);
    await engine.processNotes(notes);
    assert.deepEqual(engine.exportCache().entries.a.vector, original.entries.a.vector);
  }
  const legacy = structuredClone(original);
  legacy.entries.a.vector = syntheticVector;
  legacy.entries.a.contentHash = hashContent(notes[0].text);
  engine.loadCache(legacy);
  await engine.processNotes(notes);
  assert.deepEqual(engine.exportCache().entries.a.vector, original.entries.a.vector);
  engine.loadCache({ ...legacy, entries: null } as unknown as SemanticCacheFile);
  assert.deepEqual(engine.exportCache().entries, {});
});

it("restores only exact model and text snapshots before starting the worker", async (t) => {
  const { engine, next, resolve } = controlledWorker(t);
  const first = engine.processNotes(notes);
  resolve(await next());
  resolve(await next());
  await first;
  const cache = engine.exportCache();
  const cold = new LatticeSemanticEngine({ modelId, deferLayout: true }, cache);
  const ready = cold.restoreNotes(notes);
  assert.ok(ready);
  assert.equal((await ready).backend, "transformers-wasm");
  assert.equal(cold.cacheVersion, 0);
  assert.equal(cold.restoreNotes(notes.slice(0, 1)), undefined);
  assert.equal(cold.restoreNotes([notes[0], notes[0]]), undefined);
  assert.equal(cold.restoreNotes([notes[0], note("b", "Edited on disk")]), undefined);
  for (const stale of [
    { ...cache, dimension: 256 }, { ...cache, modelRevision: "other-model" },
    { ...cache, entries: { ...cache.entries, a: { ...cache.entries.a, vector: [] } } },
  ]) {
    cold.loadCache(stale);
    assert.equal(cold.restoreNotes(notes), undefined);
  }
});

it("does not request disk rewrites for unchanged warm positions or unchanged indexes", async () => {
  const engine = new LatticeSemanticEngine({ deferLayout: true });
  const layout = { version: 1 as const, nextCaptureOrder: 1, notes: {} };
  const positions = { a: { x: 1, y: 2 }, b: { x: 3, y: 4 } };
  await engine.processNotes(notes, layout);
  const indexedVersion = engine.cacheVersion;
  assert.ok(indexedVersion > 0);
  engine.updateAutoPositions(positions, layout);
  const settledVersion = engine.cacheVersion;
  assert.ok(settledVersion > indexedVersion);
  await engine.processNotes(notes, layout);
  engine.updateAutoPositions(positions, layout);
  assert.equal(engine.cacheVersion, settledVersion);
  const restored = new LatticeSemanticEngine({ deferLayout: true }, engine.exportCache());
  await restored.restoreNotes(notes, layout);
  restored.updateAutoPositions(positions, layout);
  assert.equal(restored.cacheVersion, 0);
  restored.updateAutoPositions({ a: { x: 2, y: 2 } }, layout);
  assert.equal(restored.cacheVersion, 1);
  await restored.rebuildCache(notes, layout);
  assert.equal(restored.cacheVersion, 2);
});

it("resumes completed rows on rapid edits without publishing partial data or remembering queries", async (t) => {
  const { engine, next, resolve, requests } = controlledWorker(t);
  const events: number[][] = [];
  engine.onProgress = (done, total) => { events.push([done, total]); };
  const controller = new AbortController();
  const opening = engine.processNotes(notes, undefined, controller.signal);
  resolve(await next());
  const old = await next();
  controller.abort();
  await assert.rejects(opening, { name: "AbortError" });
  assert.deepEqual(engine.exportCache().entries, {});
  const edited = [notes[0], note("b", "Fresh edit")];
  const newest = engine.processNotes(edited);
  const request = await next();
  assert.deepEqual(request.texts, ["Fresh edit"]);
  resolve(request);
  await newest;
  resolve(old);
  assert.deepEqual(events, [[0, 2], [1, 2], [1, 2], [2, 2]]);
  const query = engine.searchNotes("Upcoming thought", edited);
  resolve(await next());
  await query;
  const capture = engine.processNotes([...edited, note("c", "Upcoming thought")]);
  const input = await next();
  assert.deepEqual(input.texts, ["Upcoming thought"]);
  resolve(input);
  await capture;
  assert.equal(requests.length, 0);
});

it("invalidates links beyond the embedding window without running the model again", async (t) => {
  const { engine, next, resolve, requests } = controlledWorker(t);
  const prefix = "Unrelated background information. ".repeat(80);
  const original = [note("a", prefix + "Summary"), note("b", "Destination")];
  const layout = { version: 1 as const, nextCaptureOrder: 1, notes: {} };
  const first = engine.processNotes(original, layout);
  resolve(await next());
  resolve(await next());
  await first;
  engine.updateAutoPositions({ a: { x: 0, y: 0 }, b: { x: 3, y: 4 } }, layout);
  const before = engine.exportCache();
  const changed = [note("a", prefix + "See [[Destination]]"), original[1]];
  assert.equal(engine.restoreNotes(changed, layout), undefined);
  const graph = await engine.processNotes(changed, layout);
  assert.equal(requests.length, 0);
  assert.equal(graph.edges[0]?.evidence?.kind, "wikilink");
  assert.deepEqual(graph.nodes.map((n) => n.layoutChanged), [true, false]);
  const after = engine.exportCache();
  assert.equal(before.entries.a.contentHash, after.entries.a.contentHash);
  assert.notEqual(before.entries.a.contextHash, after.entries.a.contextHash);
});

it("notifies mounted Spaces once on a permanent query timeout and lets them rebuild on fallback", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { engine, embedder, next, resolve, worker } = controlledWorker(t);
  const initial = engine.processNotes(notes);
  resolve(await next());
  resolve(await next());
  await initial;
  let failures = 0;
  const stop = embedder.onBackendFailure(() => { failures++; });
  const search = engine.searchNotes("milk", notes);
  await next();
  t.mock.timers.tick(30_001);
  await assert.rejects(search, /timed out/);
  assert.equal(worker().terminated, true);
  assert.equal(failures, 1);
  assert.equal(embedder.pendingCount, 0);
  embedder.terminate();
  assert.equal(failures, 1);
  const fallback = await engine.processNotes(notes);
  assert.equal(fallback.backend, "local-hybrid");
  assert.equal((await engine.searchNotes("milk", notes))[0].note.id, "a");
  stop();
});

it("uses the same full-Space ambiguity and tag frequency when placing a pin subset", async () => {
  const engine = new LatticeSemanticEngine({ deferLayout: true });
  const source = note("source", "Compare [[Alpha]] with the stars once the clouds break");
  const pin = note("pin", "# Alpha\n\nTax advice to business owners");
  const other = note("other", "# Alpha\n\nPreserving wedding photos");
  const author = note("reference", "Compass [[pin]]");
  const all = [source, pin, other, author];
  const full = await engine.processNotes(all);
  const edges = await engine.computeKingEdges([source, pin]);
  assert.deepEqual(edges, full.edges.filter(e => [e.source, e.target].every(id => [source.id, pin.id].includes(id))));
  assert.ok(!edges.some(edge => edge.evidence?.kind === "wikilink"));
  const cleared = all.filter(n => n.id !== other.id);
  await engine.processNotes(cleared);
  const result = await engine.computeKingEdges([source, pin]);
  assert.equal(result.length, 1);
  assert.equal(result[0].evidence?.kind, "wikilink");
  const tagged = ["Seoul trip", "Discrete probability", "Stronger coffee"].map((text, i) => note("tag" + i, text + " #blue"));
  await engine.processNotes(tagged);
  const tags = await engine.computeKingEdges(tagged.slice(0, 2));
  assert.equal(tags[0]?.evidence?.contextScore, 0.15);
});

it("invalidates a prior settlement after an interrupted change from MiniLM to fallback", async t => {
  const { engine, resolve, next } = controlledWorker(t);
  const { emptyLayout, ensureCaptureOrders, pinNote } = await import("../src/layoutStore.ts");
  const layout = pinNote(ensureCaptureOrders(notes, emptyLayout()).layout, "a", notes[0].date, -120, 72);
  const graph = engine.processNotes(notes, layout);
  resolve(await next());
  resolve(await next());
  await graph;
  engine.updateAutoPositions({ b: { x: 42, y: -84 } }, layout);
  const options = { deferLayout: true };
  const switched = new LatticeSemanticEngine(options, engine.exportCache());
  const changed = await switched.processNotes(notes, layout);
  assert.equal(changed.backend, "local-hybrid");
  // The new index reached disk. Its physics job did not finish before quit.
  const restarted = new LatticeSemanticEngine(options, switched.exportCache());
  const pending = await restarted.processNotes(notes, layout);
  assert.ok(pending.nodes[1].layoutChanged);
  assert.deepEqual(pending.nodes[0].position, { x: -120, y: 72 });
  restarted.updateAutoPositions({ b: { x: 24, y: 26 } }, layout);
  const settled = await new LatticeSemanticEngine(options, restarted.exportCache()).processNotes(notes, layout);
  assert.ok(settled.nodes.every(n => !n.layoutChanged));
});

it("refreshes layout without re-embedding when only the reference extraction changes", async t => {
  const { engine, next, resolve, requests } = controlledWorker(t);
  const original = [{ ...note("a", "@library"), markdown: "`@library`" }, note("b", "Ask @library")];
  const layout = { version: 1 as const, nextCaptureOrder: 1, notes: {} };
  const first = engine.processNotes(original, layout);
  resolve(await next());
  resolve(await next());
  await first;
  engine.updateAutoPositions({ a: { x: 0, y: 0 }, b: { x: 3, y: 4 } }, layout);
  const before = engine.exportCache();
  const changed = [{ ...original[0], contextText: "" }, original[1]];
  assert.equal(engine.restoreNotes(changed, layout), undefined);
  const graph = await engine.processNotes(changed, layout);
  assert.equal(requests.length, 0);
  assert.deepEqual(graph.nodes.map(n => n.layoutChanged), [true, false]);
  const after = engine.exportCache();
  assert.equal(before.entries.a.contentHash, after.entries.a.contentHash);
  assert.notEqual(before.entries.a.contextHash, after.entries.a.contextHash);
});

it("embeds canonical equivalents once and refreshes old decomposed script cues beyond the prefix", async t => {
  const { engine, next, resolve, requests } = controlledWorker(t);
  const phrase = "생일 축하 Café";
  const pair = [note("a",phrase),note("b",phrase.normalize("NFD"))];
  const first = engine.processNotes(pair);
  const request = await next();
  assert.deepEqual(request.texts,[phrase]);
  resolve(request);
  await first;
  assert.equal(requests.length,0);
  assert.equal(pair[1].text,phrase.normalize("NFD"));
  const cache = engine.exportCache();
  assert.equal(cache.entries.a.contentHash,cache.entries.b.contentHash);
  assert.notEqual(cache.entries.a.contextHash,cache.entries.b.contextHash);

  const text = "운동 ".repeat(900) + phrase.normalize("NFD");
  const long = [note("a",text)];
  const second = engine.processNotes(long);
  resolve(await next());
  await second;
  const previous = engine.exportCache();
  previous.entries.a.contextHash = hashContent(text); // Pre-normalization full source.
  engine.loadCache(previous);
  assert.equal(await engine.restoreNotes(long),undefined);
  await engine.processNotes(long);
  assert.equal(requests.length,0);
  assert.notEqual(engine.exportCache().entries.a.contextHash,previous.entries.a.contextHash);
  assert.ok(await engine.restoreNotes(long));
});
