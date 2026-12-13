// Isolate cancellation from scoring changes and from canvas drawing. Use
// Node with browser-style task yields, the same fallback vectors and pins.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { LatticeSemanticEngine } from "../../src/engine/semanticEngine.ts";

globalThis.window = {};
const count = 2500, requests = 5, gapMs = 95;
const pins = Array.from({length:count}, (_,i) => ({
  id:"2026-12-12@" + i.toString(16), date:"2026-12-12",
  text:"Device configuration " + i + " simulation variant " + i%11,
  pinned:true, isTask:false, isCompleted:false,
}));
const engine = new LatticeSemanticEngine({deferLayout:true, modelId:"local-hybrid-v2"});
await engine.processNotes(pins);
const digest = result => createHash("sha256").update(JSON.stringify(result)).digest("hex");
const reference = digest(await engine.computeKingEdges(pins));
async function run(cancel) {
  const jobs = [];
  let previous, aborted = 0;
  const start = performance.now();
  for (let i = 0; i < requests; i++) {
    if (i) await wait(gapMs);
    if (cancel) previous?.abort();
    previous = new AbortController();
    jobs.push(engine.computeKingEdges(pins, cancel ? previous.signal : undefined).catch(error => {
      if (error.name !== "AbortError") throw error;
      aborted++;
    }));
  }
  const all = await Promise.all(jobs);
  const elapsed = performance.now() - start;
  assert.equal(digest(all.at(-1)), reference);
  return {cancel, aborted, elapsedMs:Math.round(elapsed*10)/10};
}
const trials = [];
for (const order of [[false,true],[true,false],[false,true]]) {
  for (const cancel of order) trials.push(await run(cancel));
}
console.log(JSON.stringify({node:process.version, cpu:cpus()[0].model, count, requests, gapMs, reference, trials},null,2));
