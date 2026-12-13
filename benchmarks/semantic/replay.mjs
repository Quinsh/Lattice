// App-style incremental indexing, isolated from DOM layout and disk writes.
// Report first population separately from five rounds of updates in one engine.
import assert from "node:assert/strict";
import { LatticeSemanticEngine } from "../../src/engine/semanticEngine.ts";

const median = times => times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
const repeats = 5;
const results = [];
for (const size of [500, 1000, 5000]) {
  const engine = new LatticeSemanticEngine({ deferLayout: true });
  const notes = Array.from({ length: size }, (_, i) => ({
    id: "n" + i, date: "2026-01-01", isTask: false, isCompleted: false,
    text: `Check local search indexing on sample number ${i} #testing`,
  }));
  async function sample() {
    const start = performance.now();
    const graph = await engine.processNotes(notes);
    const elapsed = performance.now() - start;
    assert.equal(graph.nodes.length, notes.length);
    assert.equal(graph.backend, "local-hybrid");
    return Number(elapsed.toFixed(2));
  }
  const initialMs = await sample();
  const unchanged = [], edit = [], append = [];
  for (let i = 1; i <= repeats; i++) {
    unchanged.push(await sample());
    // Preserve tag frequencies and order. Reordering, deleting a note or
    // changing global context may require a full pairwise scan.
    notes[11 * i] = { ...notes[11 * i], text: `Different note ${i} #testing` };
    edit.push(await sample());
    notes.push({ ...notes[0], id: "new" + i, text: `Another new thought ${i}` });
    append.push(await sample());
  }
  results.push({ size, initialMs, unchangedMs: median(unchanged), editMs: median(edit), appendMs: median(append) });
}
console.log(JSON.stringify({ node: process.version, repeats, results }, null, 2));
