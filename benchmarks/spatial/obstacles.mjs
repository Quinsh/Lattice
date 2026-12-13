// Deterministic two-pin bottlenecks with an almost equally relevant blocker.
// node benchmarks/spatial/obstacles.mjs [checkout-root]
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2] ?? ".";
const { SpaceSimulation } = await import(pathToFileURL(resolve(root, "src/engine/physics2d.ts")));
const edges = [
  { source: "moving", target: "lower", similarity: .609999 },
  { source: "moving", target: "winner", similarity: .61 },
];

function* fixtures() {
  for (const width of [40,65,120,185]) for (const height of [24,60,110])
  for (const w of [60,120,220]) for (const h of [24,60,120])
  for (const x of [250,400,600,1000,1600]) for (const y of [0,10,-20])
  for (const gap of [10,30,55]) {
    const obstacle = { x: 0, width: w, height: h, pinned: true };
    yield [
      { ...obstacle, id: "lower", y: -(h + gap) / 2 },
      { ...obstacle, id: "upper", y: (h + gap) / 2 },
      { id: "winner", pinned: true, x, y: 0, width: 50, height: 24 },
      { id: "moving", x: -(width + w) / 2 - 20, y, width, height, hasSavedPosition: true },
    ];
  }
}

// Reference distance for default spacing, gap 14 and score .61.
function tooFar(card, pin) {
  const dx = Math.abs(pin.x - card.x), dy = Math.abs(pin.y - card.y);
  const d = Math.hypot(dx, dy);
  const x = ((pin.width + card.width) / 2 + 14) / Math.max(dx / d, .05);
  const y = ((pin.height + card.height) / 2 + 14) / Math.max(dy / d, .05);
  const preferred = Math.min(x, y) + 38 * (.15 + 3 * Math.exp(-4.5 * .61));
  return d > 2 * preferred;
}

for (const mode of ["instant", "space"]) {
  const stats = { mode, fixtures: 0, tooFar: 0, wrongSide: 0, collisions: 0, movedPins: 0 };
  for (const nodes of fixtures()) {
    const after = new SpaceSimulation(nodes, edges, {
      mode, repulsionRange: 90, existingAnchor: mode === "space" ? .0003 : .016,
    }).settleAll();
    const card = after[3];
    stats.fixtures++;
    if (tooFar(card, after[2])) stats.tooFar++;
    if (card.x < 0) stats.wrongSide++;
    for (const [i,pin] of after.slice(0,3).entries()) {
      if (pin.x !== nodes[i].x || pin.y !== nodes[i].y) stats.movedPins++;
      if (Math.abs(card.x - pin.x) + .001 < (card.width + pin.width) / 2 &&
          Math.abs(card.y - pin.y) + .001 < (card.height + pin.height) / 2) stats.collisions++;
    }
  }
  console.log(JSON.stringify(stats));
}
