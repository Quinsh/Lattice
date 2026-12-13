// Cold graph construction only. The engine's Auto place path uses the same
// pair scoring as a full Space, without rendering or physics in either version.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    source: { type: "string", default: fileURLToPath(new URL("../..", import.meta.url)) },
    sizes: { type: "string", default: "50,100,250,500" },
    repeats: { type: "string", default: "3" },
    cases: { type: "string", default: "sharedTag,varied,identical" },
  },
});
const { LatticeSemanticEngine } = await import(pathToFileURL(resolve(values.source, "src/engine/semanticEngine.ts")));
const sizes = values.sizes.split(",").map(Number);
const repeats = Number(values.repeats);
assert.ok([repeats, ...sizes].every((value) => Number.isInteger(value) && value > 0));

function corpus(kind, size) {
  let seed = 1997;
  function letter() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return String.fromCharCode(97 + seed % 26);
  }
  const word = () => Array.from({ length: 8 }, letter).join("");
  return Array.from({ length: size }, (_, i) => ({
    id: "n" + String(i).padStart(5, "0"), date: "2026-01-01", isTask: false, isCompleted: false,
    text: kind === "sharedTag" ? `Check local search indexing on sample number ${i} #testing`
      : kind === "varied" ? Array.from({ length: 6 }, word).join(" ") : "Identical short capture",
  }));
}

const results = [];
await new LatticeSemanticEngine().computeKingEdges(corpus("sharedTag", 25));
for (const kind of values.cases.split(",")) {
  assert.ok(["sharedTag", "varied", "identical"].includes(kind));
  for (const size of sizes) {
    const notes = corpus(kind, size);
    const times = [];
    let edges;
    for (let i = 0; i < repeats; i++) {
      const engine = new LatticeSemanticEngine();
      const before = performance.now();
      const graph = await engine.computeKingEdges(notes);
      times.push(performance.now() - before);
      if (edges !== undefined) assert.equal(graph.length, edges);
      edges = graph.length;
    }
    const medianMs = times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
    results.push({ kind, size, medianMs: Number(medianMs.toFixed(2)), edges });
  }
}
console.log(JSON.stringify({ node: process.version, repeats, results }, null, 2));
