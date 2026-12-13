import assert from "node:assert/strict";
import { it } from "node:test";
import { fullScale, zoomAt, zoomAtCard, type Camera } from "../src/camera.ts";

const size = { w: 850, h: 560 };
const card = { w: 220, h: 80 };
const pos = { x: -5400, y: 8300 };
const screen = (camera: Camera) => ({
  x: size.w / 2 + (pos.x - camera.x) * camera.zoom * fullScale,
  y: size.h / 2 - (pos.y - camera.y) * camera.zoom * fullScale,
});

it("preserves an off-center keyboard anchor in both directions", () => {
  const from = { x: pos.x + 150, y: pos.y - 80, zoom: .5 };
  const to = zoomAtCard(from, pos, card, size, -100, .35);
  assert.equal(to.zoom, zoomAt(from, 0, 0, -100, .35).zoom);
  assert.ok(Math.abs(screen(from).x - screen(to).x) < 1e-6);
  assert.ok(Math.abs(screen(from).y - screen(to).y) < 1e-6);
  assert.deepEqual(zoomAtCard(to, pos, card, size, 100, .35), from);
});

it("nudges a growing focused card inside the frame and centers only axes that overflow", () => {
  for (const sign of [-1, 1]) {
    const from = { x: pos.x + sign * 156, y: pos.y - sign * 82, zoom: 1 };
    const next = zoomAtCard(from, pos, card, size, -100, 1);
    const center = screen(next);
    assert.ok(Math.abs(center.x - size.w / 2) + card.w * next.zoom / 2 <= size.w / 2 - 11);
    assert.ok(Math.abs(center.y - size.h / 2) + card.h * next.zoom / 2 <= size.h / 2 - 75);
    const large = zoomAtCard(next, pos, card, size, -3000, 1);
    assert.equal(large.zoom, 5);
    assert.equal(large.x, pos.x);
    assert.notEqual(large.y, pos.y);
  }
});
