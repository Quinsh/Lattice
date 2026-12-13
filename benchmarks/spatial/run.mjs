// Usage: node benchmarks/spatial/run.mjs [checkout-root] [run-count]
// All inputs are synthetic. No models, browsers, workspace files or network required.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cpus } from "node:os";
const root = process.argv[2] ?? ".";
const repeats = Number(process.argv[3] ?? 3);
const { SpaceSimulation, settleSpace2D } = await import(
  pathToFileURL(resolve(root, "src/engine/physics2d.ts")).href
);

const round = value => +value.toFixed(3);
const median = samples => {
  const sorted = samples.slice().sort((a, b) => a - b);
  return round((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2);
};

// Regular but non-overlapping starting positions approximate a previously
// populated Space. Variable sizes represent single and multi-line previews.
function fixture(count, kind) {
  const cols = Math.ceil(Math.sqrt(count));
  const nodes = [], edges = [];
  const id = i => "2026-12-01@" + i.toString(16).padStart(32, "0");
  function link(i, j, similarity) {
    edges.push({source: id(i), target: id(j), similarity});
  }
  for (let i = 0; i < count; i++) {
    const pinned = kind === "followers" ? !i : kind === "neighborhoods" && i % 40 === 0;
    const dense = kind === "followers" || kind === "duplicates";
    const node = {
      id: id(i), x: ((i % cols) - cols / 2) * (dense ? 67 : 189),
      y: (Math.floor(i / cols) - cols / 2) * (dense ? 43 : 151),
      width: kind === "duplicates" ? 95 : 42 + (i * 71 % 134),
      height: kind === "duplicates" ? 35 : 26 + (i * 23 % 110),
      pinned, hasSavedPosition: true,
    };
    if (pinned && kind === "followers") node.x = node.y = 0;
    nodes.push(node);
    if (kind === "neighborhoods" && i % 5 > 0) {
      link(i - 1, i, .63);
      if (i % 5 > 1) link(i - i % 5, i, .78);
    } else if (kind === "followers" && i) {
      link(0, i, .83);
      if (i > 1) link(i - 1, i, .56);
    } else if (kind === "duplicates") {
      for (let j = 0; j < Math.min(i, 3); j++) link(j, i, 1);
    } else if (kind === "isolated") {
      node.x = node.y = 0;
      node.hasSavedPosition = false;
      node.isNew = true;
    }
  }
  return {nodes, edges};
}

function metrics(before, after, edges) {
  const adjacent = new Set(edges.flatMap(e => [e.source + ":" + e.target, e.target + ":" + e.source]));
  let overlaps = 0, area = 0, movedPins = 0, nearestLinked = 0;
  for (const [i, a] of after.entries()) {
    if (a.pinned && (a.x !== before[i].x || a.y !== before[i].y)) movedPins++;
    let nearest = Infinity, neighbor;
    for (const [j, b] of after.entries()) {
      if (i === j) continue;
      const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      const d = dx ** 2 + dy ** 2;
      if (d < nearest) {
        nearest = d;
        neighbor = b;
      }
      if (j < i) continue;
      const w = Math.min(a.width, b.width, (a.width + b.width) / 2 - dx);
      const h = Math.min(a.height, b.height, (a.height + b.height) / 2 - dy);
      if (w > .001 && h > .001) {
        overlaps++;
        area += w * h;
      }
    }
    if (neighbor && adjacent.has(a.id + ":" + neighbor.id)) nearestLinked++;
  }
  return {overlaps, area: round(area), movedPins, nearestLinked};
}

function time(work) {
  const start = performance.now();
  const output = work();
  return [performance.now() - start, output];
}

function step(count) {
  const { nodes, edges } = fixture(count, "neighborhoods");
  const sim = new SpaceSimulation(nodes, edges, {mode: "space"});
  const times = Array.from({length: count < 5000 ? 18 : 5}, () => time(() => sim.step())[0]);
  return { count, stepMs: median(times) };
}

function settle(kind, count, mode = "instant") {
  const { nodes, edges } = fixture(count, kind);
  const times = [];
  let settled, ticks;
  for (let run = 0; run < repeats; run++) {
    const [duration, result] = time(() => {
      if (kind === "isolated") return settleSpace2D(nodes, edges, {mode});
      const sim = new SpaceSimulation(nodes, edges, {mode});
      const result = sim.settleAll();
      ticks = sim.ticks;
      return result;
    });
    times.push(duration);
    settled = result;
  }
  return {kind, count, mode, ticks, settleMs: median(times), ...metrics(nodes, settled, edges)};
}

console.log(JSON.stringify({cpu: cpus()[0].model, node: process.version, repeats}));
step(100);
settle("neighborhoods", 50);
for (const count of [1, 10, 100, 500, 1000, 5000]) {
  console.log(JSON.stringify(step(count)));
}
for (const kind of ["neighborhoods", "isolated"]) {
  for (const count of [1, 10, 100, 500, 1000]) {
    console.log(JSON.stringify(settle(kind, count)));
  }
}
for (const kind of ["followers", "duplicates"]) {
  for (const mode of ["space", "instant"]) {
    console.log(JSON.stringify(settle(kind, 100, mode)));
  }
}
