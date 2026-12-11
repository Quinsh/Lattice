import assert from "node:assert/strict";
import { it } from "node:test";
import { cameraBetween, frameNote, fullScale } from "../src/camera.ts";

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
