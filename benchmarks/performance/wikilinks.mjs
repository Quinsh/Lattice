// time node benchmarks/performance/wikilinks.mjs [checkout] [repetitions]
import { fieldworkId as id, linkedNote, linkedCorpus } from "./fixtures.mjs";
import assert from "node:assert/strict";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [root = ".", count = "5"] = process.argv.slice(2);
const runs = Number(count);
assert(runs > 0 && runs % 2 === 1);
const { parse } = await import(pathToFileURL(resolve(root, "src/storage.ts")));
const { createWikilinkIndex } = await import(pathToFileURL(resolve(root, "src/engine/wikilinks.ts")));
const ms = n => Math.round(n * 100) / 100;

function measure(size, kind) {
  const files = linkedCorpus(size, kind);
  const expected = kind === "missing" || kind === "plain" ? 0 : size;
  const samples = [];
  let notes;
  for (let i = -1; i < runs; i++) {
    const before = notes;
    files[id(0)] = linkedNote(size,kind,0) + "\n\nRevision " + i;
    const start = performance.now();
    notes = parse(files, before);
    const parsed = performance.now();
    const index = createWikilinkIndex(notes);
    const indexed = performance.now();
    if (before) assert.equal(notes.filter((n,j) => n === before[j]).length, size - 1);
    assert.equal(notes.reduce((total,n) => total + index.outgoing(n.id).length,0),expected);
    if (expected) {
      assert.equal(index.outgoing(id(size - 1))[0],notes[0]);
      assert.equal(index.incoming(id(1))[0],notes[0]);
    }
    samples.push({ parse:ms(parsed-start), links:ms(indexed-parsed), total:ms(indexed-start) });
  }
  const [initial,...edits] = samples;
  const median = Object.fromEntries(Object.keys(initial).map(key =>
    [key, edits.map(r => r[key]).sort((a,b) => a-b)[Math.floor(runs/2)]]));
  return { size, kind, initial, median, edits };
}

const cases = [[500,"long"],[1000,"long"],[5000,"plain"],[5000,"linked"],[5000,"title"],[5000,"missing"]];
const probes = cases.map(([size,kind]) => measure(size,kind));
console.log(JSON.stringify({ cpu:cpus()[0].model, node:process.version, runs, probes },null,2));
