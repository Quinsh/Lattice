import { it } from "node:test";
import assert from "node:assert/strict";
import { emptyLayout, pinNotesBatch, unpinNote } from "../src/layoutStore.ts";
import { canRestoreMap, placementCurrent, rememberPlacement, undoPlacement, undoSpacing } from "../src/placementUndo.ts";
import { parse } from "../src/storage.ts";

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

it("replays a complete map only when the content, graph, scale and every pin match", () => {
  const notes = parse({"2026-12-09@a":"Research","2026-12-09@b":"Office hours"});
  const [a,b] = notes;
  b.pinned = true;
  b.position = { x: 418, y: -200 };
  const edges = [{source:a.id, target:b.id, similarity:.86, rawCosine:.86}];
  const view = { notes, edges, model:"m", distance:1,
    positions:new Map([[a.id, {x:5,y:10}], [b.id,b.position]]) };
  assert(canRestoreMap(view,notes,edges,1,"m"));
  assert(canRestoreMap(view,notes.map(n => ({...n})),edges.map(e => ({...e})),1,"m"));
  assert(canRestoreMap(view,[{...a,embeddingPending:true},b],[],1,"m"));
  assert(!canRestoreMap(view,notes,[],1,"m"));
  assert(!canRestoreMap(view,notes,edges,1,"new engine"));
  assert(!canRestoreMap(view,notes,edges,1.5,"m"));
  assert(!canRestoreMap(view,[a],edges,1,"m"));
  assert(!canRestoreMap(view,[{...a,markdown:"Revised"},b],edges,1,"m"));
  assert(!canRestoreMap(view,[a,{...b,position:{x:0,y:0}}],edges,1,"m"));
});
