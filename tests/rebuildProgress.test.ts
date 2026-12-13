import assert from "node:assert/strict";
import { it } from "node:test";
import { EMBEDDING_DIMENSION, LOCAL_REVISION, WebWorkerEmbedder } from "../src/engine/embedder.ts";
import { LatticeSemanticEngine, type AtomicNote } from "../src/engine/semanticEngine.ts";

const modelId = "Xenova/all-MiniLM-L6-v2";
const note = (id: string, text = id): AtomicNote =>
  ({ id, text, date: "2026-01-01", isTask: false, isCompleted: false });
const notes = ["Alpha", "Beta", "Gamma", "Delta"].map(id => note(id));

// Distinct unit vectors make reuse observable even for identical inputs.
class RecordingEmbedder extends WebWorkerEmbedder {
  revision: string = modelId;
  calls: string[] = [];
  override get activeModelRevision() { return this.revision; }
  override async ensureInitialized() { return this.revision === modelId; }
  override async embedBatch(
    texts: string[], signal?: AbortSignal, onVector?: (i: number, vector: number[]) => void,
  ) {
    return texts.map((text, i) => {
      signal?.throwIfAborted();
      const vector = new Array<number>(EMBEDDING_DIMENSION).fill(0);
      vector[this.calls.length] = 1;
      this.calls.push(text);
      onVector?.(i, vector);
      return vector;
    });
  }
}

function setup() {
  const worker = new RecordingEmbedder(modelId);
  const engine = new LatticeSemanticEngine({ modelId, deferLayout: true }, null, worker);
  const progress: number[][] = [];
  let cancel: AbortController | undefined;
  let stop = 0;
  engine.onProgress = (done, total) => {
    progress.push([done, total]);
    if (done === stop) cancel?.abort();
  };
  async function interrupt(snapshot: AtomicNote[], after: number, request?: symbol) {
    cancel = new AbortController();
    stop = after;
    await assert.rejects(engine.rebuildCache(snapshot, undefined, cancel.signal, request), { name: "AbortError" });
    assert.equal(engine.getStatus().pendingCount, 0);
    cancel = undefined;
  }
  return { engine, worker, progress, interrupt };
}

it("resumes only matching completed inputs across multiple captures during one forced rebuild", async () => {
  const { engine, worker, progress, interrupt } = setup();
  await engine.processNotes(notes);
  const before = engine.exportCache();
  const version = engine.cacheVersion;
  progress.length = 0;

  const request = Symbol();
  await interrupt(notes, 2, request);
  const edited = [notes[0], note("Beta", "Updated"), ...notes.slice(2), note("New")];
  await interrupt(edited, 3, request);
  assert.deepEqual(engine.exportCache(), before);
  assert.equal(engine.cacheVersion, version);

  const latest = [edited[4], edited[1], notes[0], notes[3], note("Copy", " Alpha ")];
  await engine.rebuildCache(latest, undefined, undefined, request);
  assert.deepEqual(worker.calls, [
    "Alpha", "Beta", "Gamma", "Delta", // initial committed index
    "Alpha", "Beta", "Updated", "Gamma", "New", "Delta",
  ]);
  assert.deepEqual(progress, [
    [0, 4], [1, 4], [2, 4],
    [1, 5], [2, 5], [3, 5],
    [2, 4], [3, 4], [4, 4],
  ]);
  const { entries } = engine.exportCache();
  assert.deepEqual(Object.keys(entries), latest.map(n => n.id));
  assert.deepEqual(latest.map(n => entries[n.id].vector.indexOf(1)), [8, 6, 4, 9, 4]);
  assert.equal(engine.cacheVersion, version + 1);
  await engine.rebuildCache(latest, undefined, undefined, request);
  assert.deepEqual(worker.calls.slice(10), ["New", "Updated", "Alpha", "Delta"]);
});

it("isolates partial forced rows from ordinary indexing, fresh requests and backend changes", async () => {
  const { engine, worker, interrupt } = setup();
  await interrupt(notes, 1);
  await interrupt(notes, 1);
  const request = Symbol();
  await interrupt(notes, 1, request);
  worker.revision = LOCAL_REVISION;
  await interrupt(notes, 1, request);
  await engine.processNotes(notes);
  assert.deepEqual(worker.calls, ["Alpha", "Alpha", "Alpha", "Alpha", "Alpha", "Beta", "Gamma", "Delta"]);
  assert.equal(engine.exportCache().modelRevision, LOCAL_REVISION);
});
