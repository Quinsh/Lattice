import { it } from "node:test";
import assert from "node:assert/strict";
import { emptyLayout, pinNotesBatch, unpinNote } from "../src/layoutStore.ts";
import { placementCurrent, rememberPlacement, undoPlacement, undoSpacing } from "../src/placementUndo.ts";

const pins = (x: number, y: number, ids = ["a", "b"]) =>
  ids.map((id, i) => ({id, date:"2026-12-10", x:x + i, y:y - i}));

it("coalesces distance changes and restores only the affected full-precision coordinates", () => {
  const original = pinNotesBatch(emptyLayout(), pins(1.28172, 4.315));
  const step = pinNotesBatch(original, pins(30,40));
  const first = rememberPlacement(original, step, pins(30,40));
  const last = pinNotesBatch(step, pins(80,90));
  const change = rememberPlacement(step, last, pins(80,90), first);
  const withAnother = pinNotesBatch(last, pins(-100, -20, ["c"]));
  const restored = undoPlacement(withAnother, change);
  assert.equal(restored.notes.a.x, original.notes.a.x);
  assert.equal(restored.notes.b.y, original.notes.b.y);
  assert.equal(restored.notes.c, withAnother.notes.c);
  assert.equal(restored.nextCaptureOrder, withAnother.nextCaptureOrder);
});

it("invalidates stale undo on release, manual move and a different set of visible pins", () => {
  const before = pinNotesBatch(emptyLayout(), pins(1,2,["a","b","c"]));
  const after = pinNotesBatch(before, pins(10,20));
  const undo = rememberPlacement(before, after, pins(10,20));
  for (const manual of [unpinNote(after, "a"), pinNotesBatch(after,pins(22,33,["b"]))]) {
    assert.equal(placementCurrent(manual,undo), false);
    assert.equal(undoPlacement(manual,undo), manual);
  }
  const filtered = pins(300,400,["b","c"]);
  const last = pinNotesBatch(after, filtered);
  const second = rememberPlacement(after, last, filtered, undo);
  const undone = undoPlacement(last,second);
  assert.equal(undone.notes.a, after.notes.a);
  assert.equal(undone.notes.b.x, after.notes.b.x);
  assert.equal(undone.notes.c.x, after.notes.c.x);
});

it("keeps Auto place, slider changes and Reset separate and respects newer settings", () => {
  const a = pins(10,20);
  const initial = pinNotesBatch(emptyLayout(), a);
  const placed = pinNotesBatch(initial, pins(40,50));
  const manual = rememberPlacement(initial, placed, a);
  const adjusting = rememberPlacement(placed, placed, a, manual, {from:1.25, to:1.35});
  assert.equal(undoPlacement(placed, adjusting), placed);
  const last = rememberPlacement(placed, placed, a, adjusting, {from:1.35, to:1.4});
  assert.deepEqual(last.distance, {from:1.25, to:1.4});
  assert.deepEqual(undoSpacing({kingDistance:1.4, nodeDistance:2}, last),
    {kingDistance:1.25, nodeDistance:2});
  assert.equal(undoSpacing({kingDistance:1.6, nodeDistance:2}, last), undefined);
  const reset = rememberPlacement(placed, placed, a, last, {from:1.4, to:1, resetFloating:2});
  assert.deepEqual(undoSpacing({kingDistance:1, nodeDistance:1}, reset),
    {kingDistance:1.4, nodeDistance:2});
});
