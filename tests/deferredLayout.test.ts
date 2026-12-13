import assert from "node:assert/strict";
import { it } from "node:test";
import { LatticeSemanticEngine } from "../src/engine/semanticEngine.ts";
import { emptyLayout, ensureCaptureOrders, pinNote, unpinNote } from "../src/layoutStore.ts";
import type { AtomicNote } from "../src/engine/types.ts";

const notes: AtomicNote[] = ["Book train", "Train tickets", "Buy coffee filters"].map((text, i) => ({
  id: "n" + i, text, date: "2026-01-15", isTask: false, isCompleted: false,
}));
const layout = ensureCaptureOrders(notes, emptyLayout()).layout;
const pinned = pinNote(layout, "n0", notes[0].date, 123, 456);
const positions = { n1: { x: -15, y: 17 }, n2: { x: 42, y: 1 } };
const deferred = { deferLayout: true };

it("defers placement until measurement, then restores settled coordinates only for unchanged layouts", async () => {
  const engine = new LatticeSemanticEngine(deferred);
  const first = await engine.processNotes(notes, pinned);
  assert.deepEqual(first.nodes.map((n) => n.position), [{ x: 123, y: 456 }, undefined, undefined]);
  assert.ok(first.nodes.every((n) => n.layoutChanged));
  assert.equal(engine.exportCache().entries.n1.autoPosition, undefined);
  engine.updateAutoPositions(positions, pinned);
  const cache = engine.exportCache();
  const restored = await new LatticeSemanticEngine(deferred, cache).processNotes(notes, pinned);
  assert.ok(restored.nodes.every((n) => !n.layoutChanged));
  assert.deepEqual(restored.nodes[1].position, positions.n1);
  const unpinned = await new LatticeSemanticEngine(deferred, cache).processNotes(notes, unpinNote(pinned, "n0"));
  assert.ok(unpinned.nodes.every((n) => n.layoutChanged));
  const moved = pinNote(pinned, "n0", notes[0].date, 111, 999);
  const movedGraph = await new LatticeSemanticEngine(deferred, cache).processNotes(notes, moved);
  assert.ok(movedGraph.nodes.every((n) => n.layoutChanged));
  assert.deepEqual(movedGraph.nodes[0].position, { x: 111, y: 999 });
});

it("marks edits locally and recognizes an interrupted settlement or deleted card on restart", async () => {
  const engine = new LatticeSemanticEngine(deferred);
  await engine.processNotes(notes, pinned);
  engine.updateAutoPositions(positions, pinned);
  const before = engine.exportCache();
  const edited = notes.map((n, i) => i === 1 ? { ...n, text: "New project ideas" } : n);
  const changed = await engine.processNotes(edited, pinned);
  assert.deepEqual(changed.nodes.map((n) => n.layoutChanged), [false, true, false]);
  assert.deepEqual(changed.nodes[1].position, positions.n1);
  const restarted = await new LatticeSemanticEngine(deferred, engine.exportCache()).processNotes(edited, pinned);
  assert.ok(restarted.nodes.every((n) => n.layoutChanged));
  const removed = await new LatticeSemanticEngine(deferred, before).processNotes(notes.slice(0, 2), pinned);
  assert.ok(removed.nodes.every((n) => n.layoutChanged));
});

it("keeps queued snapshots stable across position updates and subsequent edits", async () => {
  const engine = new LatticeSemanticEngine(deferred);
  await engine.processNotes(notes, pinned);
  engine.updateAutoPositions(positions, pinned);
  const queued = engine.snapshotCache();
  const copy = structuredClone(queued);
  engine.updateAutoPositions({ n1: { x: 999, y: 888 } }, pinned);
  await engine.processNotes([{ ...notes[0], text: "Edited" }], pinned);
  assert.deepEqual(queued, copy);
  assert.notDeepEqual(queued, engine.exportCache());
});

it("seeds from legacy floating coordinates once and restores measured settlement on relaunch", async () => {
  const legacy = structuredClone(pinned);
  Object.assign(legacy.notes.n1, { x: 101, y: 202 });
  const engine = new LatticeSemanticEngine(deferred);
  const first = await engine.processNotes(notes, legacy);
  assert.deepEqual(first.nodes[1].position, { x: 101, y: 202 });
  engine.updateAutoPositions(positions, legacy);
  const restored = await new LatticeSemanticEngine(deferred, engine.exportCache()).processNotes(notes, legacy);
  assert.deepEqual(restored.nodes[1].position, positions.n1);
  assert.equal(restored.nodes[1].layoutChanged, false);
  assert.deepEqual(restored.nodes[0].position, { x: 123, y: 456 });
  assert.equal(legacy.notes.n1.x, 101);
});
