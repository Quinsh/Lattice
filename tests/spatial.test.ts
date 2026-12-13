import assert from "node:assert/strict";
import { it } from "node:test";
import { fullScale, zoomAt } from "../src/camera.ts";
import { SpaceSimulation, seedCloud, resolvePairwiseCollisions, type PhysicsCardNode } from "../src/engine/physics2d.ts";

function noOverlaps(nodes: PhysicsCardNode[]) {
  for (const [i, a] of nodes.entries()) {
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
    for (const b of nodes.slice(i + 1)) {
      if (a.pinned && b.pinned) continue;
      assert.ok(Math.abs(a.x - b.x) >= (a.width + b.width) / 2 ||
        Math.abs(a.y - b.y) >= (a.height + b.height) / 2,
      `${a.id} overlaps ${b.id}`);
    }
  }
}

const grid = (count: number) => Array.from({ length: count }, (_, i) => ({
  id: String(i), x: (i % 10 - 5) * 67, y: (Math.floor(i / 10) - 5) * 43,
  width: 42 + i * 71 % 134, height: 26 + i * 23 % 110,
}));

for (const mode of ["space", "instant"] as const) {
  it(`${mode} clears a dense, mixed-size cloud without moving its manual pin`, () => {
    const nodes = grid(100);
    const pin = { ...nodes[0], x: 0, y: 0, pinned: true };
    const simulation = new SpaceSimulation([pin, ...nodes.slice(1)],
      nodes.slice(1).map(n => ({ source: pin.id, target: n.id, similarity: .83 })),
      { mode });
    let lastStep = 0;
    while (!simulation.settled) {
      const before = simulation.nodes.map(n => ({ x: n.x, y: n.y }));
      simulation.step();
      lastStep = Math.max(...simulation.nodes.map((n, i) =>
        Math.hypot(n.x - before[i].x, n.y - before[i].y)));
      assert.equal(simulation.nodes[0].x, 0);
      assert.equal(simulation.nodes[0].y, 0);
    }
    noOverlaps(simulation.nodes);
    if (mode === "space") assert.ok(lastStep < 1, "final frame must not snap");
  });

  it(`${mode} separates identical cards after sparse graph pruning`, () => {
    const nodes = grid(70).map(n => ({ ...n, width: 95, height: 35 }));
    const edges = nodes.flatMap((a, i) =>
      nodes.slice(0, Math.min(i, 3)).map(b =>
        ({ source: a.id, target: b.id, similarity: 1 })));
    noOverlaps(new SpaceSimulation(nodes, edges, { mode }).settleAll());
  });
}

it("broad phase handles negative cells, long cards, and active-only edits", () => {
  const distant = grid(60).map((n, i) => ({ ...n, x: 10000 + i * 500 }));
  const nearby = [
    { id: "p", x: -.5, y: -300, width: 380, height: 140, pinned: true },
    { id: "active", x: .5, y: -301, width: 70, height: 45 },
  ];
  const result = new SpaceSimulation([...distant, ...nearby], [], {
    activeIds: new Set(["active"]),
  }).settleAll();
  noOverlaps(result);
  assert.equal(result.at(-2)!.x, -.5);
  assert.equal(result.at(-2)!.y, -300);
  for (const [i, old] of distant.entries()) {
    assert.equal(result[i].x, old.x);
    assert.equal(result[i].y, old.y);
  }
});

it("cold placement is repeatable and never reseeds pins or cached cards", () => {
  const nodes = [
    { ...grid(1)[0], id: "manual", pinned: true, x: 450, y: -175 },
    { ...grid(1)[0], id: "saved", hasSavedPosition: true, x: 745, y: 960 },
    ...grid(100),
  ];
  const first = structuredClone(nodes), second = structuredClone(nodes);
  seedCloud(first, []);
  seedCloud(second, []);
  assert.deepEqual(first, second);
  assert.deepEqual(first.slice(0, 2), nodes.slice(0, 2));
  assert.equal(new Set(first.map(n => n.x)).size, nodes.length);
});

it("restore repairs dense overlaps without nudging unrelated cards or author pins", () => {
  const distant = { id: "distant", x: 30000, y: -4000, width: 120, height: 70 };
  const input = [distant, ...grid(60).map((n, i) => ({ ...n, x: 0, y: 0, pinned: i === 0 }))];
  const settled = resolvePairwiseCollisions(input, undefined, 1);
  noOverlaps(settled);
  assert.deepEqual(settled[0], distant);
  assert.deepEqual(settled[1], input[1]);
  assert.deepEqual(input[2].x, 0);
  assert.deepEqual(input[2].y, 0);
  assert.deepEqual(resolvePairwiseCollisions(settled, undefined, .9), settled);
});

it("wheel zoom keeps the world point under the cursor through clamping and bursts", () => {
  const camera = { x: -630, y: 220, zoom: .47 };
  const dx = 450, dy = -280;
  const worldX = camera.x + dx / (camera.zoom * fullScale);
  const worldY = camera.y - dy / (camera.zoom * fullScale);
  let current = camera;
  for (const delta of [8, 8, 3, -40, 8000, -9500, 260]) {
    current = zoomAt(current, dx, dy, delta, .75);
    assert.ok(current.zoom <= 5 && current.zoom >= .02);
    assert.ok(Math.abs((worldX - current.x) * current.zoom * fullScale - dx) < 1e-7);
    assert.ok(Math.abs((current.y - worldY) * current.zoom * fullScale - dy) < 1e-7);
  }
});
