import assert from "node:assert/strict";
import { it } from "node:test";
import { EMBEDDING_DIMENSION } from "../src/engine/embedder.ts";
import type { EmbeddingIndex } from "../src/engine/embeddingIndex.ts";
import { scoreGraph } from "../src/engine/graphScorer.ts";
import { resolvePinGravity, type PinWinners } from "../src/engine/physics2d.ts";
import type { AtomicNote, SemanticEngineConfig } from "../src/engine/types.ts";

const config: SemanticEngineConfig = {
  modelId: "local-hybrid-v2", enableContextRules: true, maxNominationsPerNote: 0,
};

function vector(x: number) {
  const result = Array<number>(EMBEDDING_DIMENSION).fill(0);
  result[0] = x;
  result[1] = Math.sqrt(1 - x * x);
  return result;
}

function fixture(count = 144, pins = 32) {
  const notes: AtomicNote[] = Array.from({ length: count }, (_, i) => ({
    id: "n" + String(i).padStart(4, "0"), text: "item " + i, date: "2026-01-01",
    isCompleted: false, isTask: false, captureOrder: i, pinned: i < pins,
  }));
  const index: EmbeddingIndex = {
    revision: config.modelId,
    entries: new Map(notes.map(({ id }) => [id, { vector: vector(1), updatedAt: 0, contentHash: id }])),
  };
  return { notes, index };
}

type Graph = Awaited<ReturnType<typeof scoreGraph>>;

// A read of the first vector element counts one dot product for this row.
// Avoid a timing threshold sensitive to the test machine's speed.
function countScores(index: EmbeddingIndex, id: string) {
  const values = index.entries.get(id)!.vector;
  const value = values[0];
  let reads = 0;
  Object.defineProperty(values, 0, { get() { reads++; return value; } });
  return () => reads;
}

// Force the original exhaustive path through the public get() API.
function check(notes: AtomicNote[], graph: Graph, previous?: PinWinners) {
  const { edges, pinCandidates } = graph;
  const expected = resolvePinGravity(notes, edges, { get: pinCandidates.get.bind(pinCandidates) }, previous);
  const actual = resolvePinGravity(notes, edges, pinCandidates, previous);
  assert.deepEqual(actual, expected);
  return actual.winners;
}

it("reuses exact leaders for positions, scores a new pin once per row, and handles releases", async () => {
  const { notes, index } = fixture();
  const follower = notes.at(-1)!.id;
  const count = countScores(index, follower);
  const graph = await scoreGraph(notes, index, 0, config, { includePins: true });
  assert.equal(graph.edges.length, 0);
  const baseline = count();
  const resolve = (previous?: PinWinners) =>
    resolvePinGravity(notes, graph.edges, graph.pinCandidates, previous);
  const initial = resolve();
  assert.equal(initial.winners.get(follower)?.pinId, notes[0].id);
  notes[0].position = { x: -600, y: 342 };
  assert.deepEqual(resolve(initial.winners), initial);
  assert.equal(count() - baseline, 0);

  notes[0].pinned = false;
  const released = resolve(initial.winners);
  assert.equal(released.winners.get(follower)?.pinId, notes[1].id);
  assert.equal(released.winners.get(notes[0].id)?.pinId, notes[1].id);
  assert.equal(released.changedFollowers.size, released.winners.size);
  assert.equal(count() - baseline, 0);
  notes[42].pinned = true;
  const added = resolve(released.winners);
  assert.equal(added.winners.has(notes[42].id), false);
  assert.equal(count() - baseline, 1);
  assert.equal(initial.winners.get(follower)?.pinId, notes[0].id);

  // Both cached leaders have now retired. An unpruned third pin must win.
  notes[1].pinned = false;
  const third = check(notes, graph, added.winners);
  assert.equal(third.get(follower)?.pinId, notes[2].id);
  notes[0].pinned = true;
  notes[2].pinned = false;
  assert.equal(check(notes, graph, third).get(follower)?.pinId, notes[0].id);
});

it("skips impossible rows even when a whole pin set arrives after graph scoring", async () => {
  const { notes, index } = fixture(144, 0);
  const isolated = notes.at(-1)!.id;
  index.entries.get(isolated)!.vector = vector(0);
  const count = countScores(index, isolated);
  const graph = await scoreGraph(notes, index, 0.4, config, { includePins: true });
  const baseline = count();
  for (const size of [72, 143, 144, 0, 1]) {
    const cards = notes.map((note, i) => ({ ...note, pinned: i < size }));
    const { winners } = resolvePinGravity(cards, graph.edges, graph.pinCandidates);
    assert.equal(winners.has(isolated), false);
    assert.equal(winners.size, size ? Math.max(0, notes.length - size - 1) : 0);
    assert.equal(count(), baseline);
  }
});

it("honors sub-rounding score differences, contextual ties, ID order and live subsets", async () => {
  const { notes, index } = fixture(144, 2);
  for (const [i, id] of ["Z", "a"].entries()) {
    notes[i].id = id;
    notes[i].text = i ? "Blue" : "Green";
    index.entries.set(id, { vector: vector(i ? 0.6100001 : 0.61), updatedAt: 0, contentHash: id });
  }
  notes[3].text = "See [[Blue]] and [[Green]]";
  const graph = await scoreGraph(notes, index, 0, config, { includePins: true });
  const first = check(notes, graph);
  assert.equal(first.get(notes[2].id)?.pinId, "a");
  assert.equal(first.get(notes[3].id)?.pinId, "a");
  assert.equal(first.get(notes[3].id)?.score, 0.92);
  const subset = [notes[0], notes[3], { ...notes[2], id: "unknown", pinned: true }];
  const next = check(subset, graph, first);
  assert.equal(next.size, 1);
  assert.equal(next.get(notes[3].id)?.pinId, "Z");
  assert.deepEqual(check([...notes].reverse(), graph, next), first);

  index.entries.get("a")!.vector = vector(0.61);
  const tied = await scoreGraph(notes, index, 0, config, { includePins: true, previous: graph.memo });
  assert.equal(check(notes, tied, first).get(notes[2].id)?.pinId, "Z");
});

it("matches complete rescoring after pin changes, sparse edits and appends", async () => {
  const { notes, index } = fixture(160, 12);
  for (const [i, n] of notes.entries()) index.entries.get(n.id)!.vector = vector((i % 37) / 37);
  const options = { ...config, maxNominationsPerNote: 2 };
  let graph = await scoreGraph(notes, index, 0.92, options, { includePins: true });
  let prior = check(notes, graph);
  for (let step = 0; step < 7; step++) {
    for (const i of [step, step + 12, step + 30]) notes[i].pinned = !notes[i].pinned;
    prior = check(notes, graph, prior);
    const id = notes[step + 8].id;
    index.entries.get(id)!.vector = vector(1 - step / 13);
    notes[step + 15] = { ...notes[step + 15], text: "item changed " + step };
    const appended = { ...notes[20], id: "new" + step, pinned: step % 2 === 0 };
    notes.push(appended);
    index.entries.set(appended.id, { vector: vector(step / 7), contentHash: appended.id, updatedAt: 0 });

    graph = await scoreGraph(notes, index, 0.92, options, { includePins: true, previous: graph.memo });
    const fresh = await scoreGraph(notes, index, 0.92, options, { includePins: true });
    assert.deepEqual(graph.edges, fresh.edges);
    prior = check(notes, graph, prior);
    assert.deepEqual(prior, check(notes, fresh));
  }
});
