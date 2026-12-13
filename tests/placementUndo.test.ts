import { it } from "node:test";
import assert from "node:assert/strict";
import { emptyLayout, pinNotesBatch, unpinNote } from "../src/layoutStore.ts";
import { placementCurrent, rememberPlacement, undoPlacement } from "../src/placementUndo.ts";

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
