// Compare against a local source archive. No model, app, or saved data needed.
// OLD=$(mktemp -d)
// git archive 9e48300 src package.json | tar -x -C "$OLD"
// ln -s "$PWD/node_modules" "$OLD/node_modules"
// node benchmarks/performance/pins.mjs "$OLD" 3
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { scoreGraph } from "../../src/engine/graphScorer.ts";
import { resolvePinGravity } from "../../src/engine/physics2d.ts";
import { EMBEDDING_DIMENSION, l2Normalize } from "../../src/engine/embedder.ts";

const [base, repetitions = "3"] = process.argv.slice(2);
const runs = Number(repetitions);
assert(base && Number.isInteger(runs) && runs > 0);
const previous = file => import(pathToFileURL(resolve(base, "src/engine", file)));
const before = {
  scoreGraph: (await previous("graphScorer.ts")).scoreGraph,
  resolvePinGravity: (await previous("physics2d.ts")).resolvePinGravity,
};
const after = { scoreGraph, resolvePinGravity };
const config = { enableContextRules: true, maxNominationsPerNote: 3, modelId: "local-hybrid-v2" };
const count = 2000, pins = 500, threshold = 0.4;

function fixture(dense) {
  let seed = 31;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
  const notes = Array.from({ length: count }, (_, i) => ({
    id: "n" + String(i).padStart(4, "0"), text: "synthetic note " + i, pinned: i < pins,
    date: "2026-01-01", captureOrder: i, isTask: false, isCompleted: false,
  }));
  const entries = new Map(notes.map(({ id }, i) => {
    const v = Array.from({ length: EMBEDDING_DIMENSION }, () => random() - 0.5);
    // Independent vectors yield no matches. A shared axis makes all pairs
    // qualify and puts the first pin ahead of every other candidate.
    if (dense) {
      if (!i) v.fill(0);
      v[0] = 10;
    }
    return [id, { vector: l2Normalize(v), contentHash: id, updatedAt: 0 }];
  }));
  return { notes, index: { entries, revision: config.modelId } };
}

const results = [];
for (const dense of [false, true]) {
  const { notes, index } = fixture(dense);
  const samples = new Map();
  function record(engine, step, elapsed, value) {
    const ms = Math.round(elapsed * 1000) / 1000;
    const sha256 = createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const row = samples.get(step) ?? { before: [], after: [], sha256 };
    assert.equal(row.sha256, sha256, "Output mismatch in " + step);
    row[engine === before ? "before" : "after"].push(ms);
    samples.set(step, row);
  }
  for (let run = 0; run < runs; run++) {
    for (const engine of run % 2 ? [after, before] : [before, after]) {
      const cards = notes.map(note => ({ ...note }));
      const start = performance.now();
      const graph = await engine.scoreGraph(cards, index, threshold, config, { includePins: true });
      record(engine, "graph", performance.now() - start, [graph.edges, graph.memo.nominations]);
      let prior;
      for (const step of ["initial", "move", "release", "add"]) {
        if (step === "move") cards[0].position = { x: 222, y: 333 };
        if (step === "release") cards[0].pinned = false;
        if (step === "add") cards[pins].pinned = true;
        const start = performance.now();
        const { winners, changedFollowers } = engine.resolvePinGravity(cards, graph.edges, graph.pinCandidates, prior);
        record(engine, step, performance.now() - start, [[...winners], [...changedFollowers]]);
        assert.equal(winners.size, dense ? count - pins + Number(step === "release") : 0);
        if (dense && step === "release") assert.equal(changedFollowers.size, winners.size);
        prior = winners;
      }
    }
  }
  function summary(ms) {
    const sorted = ms.toSorted((a, b) => a - b);
    const medianMs = (sorted[Math.floor((runs - 1) / 2)] + sorted[Math.floor(runs / 2)]) / 2;
    return { ms, medianMs };
  }
  for (const [step, row] of samples) {
    results.push({ dense, step, before: summary(row.before), after: summary(row.after), sha256: row.sha256 });
  }
}
console.log(JSON.stringify({
  cpu: cpus()[0].model, node: process.version, count, pins, threshold, runs,
  scope: "Synthetic graph scoring and synchronous pin resolution only. No inference, physics or rendering.",
  results,
}, null, 2));
