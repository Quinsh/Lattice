import assert from "node:assert/strict";
import { it } from "node:test";
import { adjacentCard, bookmark, cameraBetween, cardInView, entryCard, frameNote, fullScale, savedCamera } from "../src/camera.ts";

const size = { w: 850, h: 560 };

it("centers a distant search hit in the visible canvas and fits a large card", () => {
  const point = { x: -16500, y: 8800 };
  const card = { w: 600, h: 420 };
  const panelLeft = 478;
  const camera = frameNote(point, card, size, panelLeft);
  const screenX = size.w / 2 + (point.x - camera.x) * fullScale * camera.zoom;
  const screenY = size.h / 2 - (point.y - camera.y) * fullScale * camera.zoom;
  assert.ok(Math.abs(screenX - panelLeft / 2) < 0.001);
  assert.equal(screenY, size.h / 2);
  assert.ok(screenX + card.w * camera.zoom / 2 < panelLeft);
  assert.ok(screenY - card.h * camera.zoom / 2 > 46);
  assert.ok(screenY + card.h * camera.zoom / 2 < size.h - 70);
});

it("eases into each trip and retargets from the exact in-flight view", () => {
  const from = { x: -240, y: 75, zoom: 0.6 };
  const first = { x: 480, y: 150, zoom: 1.25 };
  const next = { x: 11000, y: -4300, zoom: 1.25 };
  const step = (t: number) => cameraBetween(from, first, t, size);
  assert.deepEqual(step(0), from);
  assert.deepEqual(step(1), first);
  assert.ok(step(0.1).x - from.x < step(0.5).x - step(0.4).x);
  assert.ok(first.x - step(0.9).x < step(0.5).x - step(0.4).x);
  const midway = step(0.47);
  assert.deepEqual(cameraBetween(midway, next, 0, size), midway);
  assert.ok(cameraBetween(midway, next, 0.5, size).zoom < midway.zoom);
  assert.deepEqual(cameraBetween(midway, next, 1, size), next);
  assert.deepEqual(cameraBetween(next, from, 1, size), from);
});

it("remembers the nearest visible card and fits when the restored camera would be empty", () => {
  const view = { x: 1400, y: 25, zoom: 1.5 };
  const positions = new Map([
    ["far", { x: 1480, y: 20 }], ["near", { x: 1400, y: 12 }],
  ]);
  const raw = bookmark(view, positions, size)!;
  assert.deepEqual(savedCamera(raw, positions, size), view);
  assert.equal(JSON.parse(raw).anchor, "near");
  assert.equal(savedCamera(raw, positions, { w: 500, h: 200 }), null);
  assert.equal(savedCamera(raw, new Map(), size), null);
  assert.equal(bookmark({ ...view, x: 5000 }, positions, size), null);
  positions.set("near", {x: 2050, y: -880});
  assert.equal(savedCamera(raw, positions, size), null);
});

it("ignores malformed or unsafe camera preferences", () => {
  const positions = new Map([["card", {x:0,y:0}]]);
  for (const raw of ["null", "", "{", "{}", ...[0,-1,1e9,null,"2"].map(zoom =>
    JSON.stringify({ anchor: "card", camera: {x:0,y:0,zoom} }))]) {
    assert.equal(savedCamera(raw, positions, size), null);
  }
});

it("navigates in world directions while skipping missing, filtered and nearly perpendicular cards", () => {
  const points = new Map([
    ["origin",{x:0,y:0}], ["north",{x:14,y:48}], ["east",{x:73,y:-6}],
    ["west",{x:-80,y:4}], ["south",{x:1,y:-44}], ["hidden",{x:10,y:0}],
  ]);
  const notes = ["origin","south","missing","west","north","east"].map(id => ({id}));
  const index = (key:string) => adjacentCard("origin",key,notes,points);
  assert.equal(index("ArrowLeft"),3);
  assert.equal(index("ArrowRight"),5);
  assert.equal(index("ArrowUp"),4);
  assert.equal(index("ArrowDown"),1);
  assert.equal(adjacentCard("east","ArrowRight",notes,points),undefined);
});

it("enters at the closest visible card, including when the map starts on empty sky", () => {
  const points = new Map([
    ["hidden", {x:0,y:0}], ["top", {x:0,y:105}], ["east", {x:150,y:0}], ["west", {x:-140,y:0}],
  ]);
  const notes = ["missing","top","east","west"].map(id => ({id}));
  const enter = (x:number, zoom:number) => entryCard({x,y:0,zoom}, size, notes, points);
  assert.equal(enter(0,1),3);
  assert.equal(enter(0,.5),1);
  assert.equal(enter(1200,1),2);
  assert.equal(enter(-5000,.5),3);
  assert.equal(entryCard({x:0,y:0,zoom:1},size,[],points),undefined);
});

it("recognizes an off-center card edge but excludes cards hidden under the controls", () => {
  const camera = { x: 150, y: -250, zoom: 2 };
  const card = { width: 100, height: 30 };
  const visible = (x: number, y: number) => cardInView(camera, { x, y }, card, size);
  assert.equal(visible(150, -250), true);
  assert.equal(visible(290, -250), true);
  assert.equal(visible(310, -250), false);
  assert.equal(visible(150, -175), false);
  assert.equal(visible(150, -185), true);
  assert.equal(visible(150, -320), false);
  assert.equal(visible(150, -310), true);
});
