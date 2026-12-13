import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Run one judged challenge split against a checkout, using the normal
// Markdown parser and the context API. No worker, model, renderer or scorer
// for semantic similarity is involved. Other document pairs are unjudged.
const [split = "dev", root = "."] = process.argv.slice(2);
assert.ok(split === "dev" || split === "test", "Use dev or test");
const bytes = await readFile(new URL(split + ".json", import.meta.url));
const digest = createHash("sha256").update(bytes).digest("hex");
const manifest = await readFile(new URL("splits.sha", import.meta.url), "utf8");
assert(manifest.split("\n").some(s => s.startsWith(digest + " ") && s.endsWith(split + ".json")));
const rows = JSON.parse(bytes);
assert.equal(new Set(rows.map(r => r[0])).size, rows.length);
assert(rows.every(r => r.length === 6 && r.every(v => typeof v === "string" && v.trim())));
const { parse } = await import(pathToFileURL(resolve(root, "src/storage.ts")));
const { createContextIndex } = await import(pathToFileURL(resolve(root, "src/engine/contextScorer.ts")));
const docs = [3, 4].flatMap(col => rows.map(r => r[col]));
const files = Object.fromEntries(docs.map((s, i) => ["2026-12-06@a" + (i + 1).toString(16), s]));
const notes = parse(files);
assert.equal(notes.length, docs.length);
notes.forEach((n, i) => {
  assert.equal(n.markdown, docs[i]);
  n.captureOrder = i + 1;
});
const index = createContextIndex(notes);
const kindMap = new Map([["reference", "shared-reference"], ["link", "wikilink"], ["tag", "tag"], ["none", "none"]]);
const written = new Set(kindMap.values());
const results = rows.map(([id, desired, focus], i) => {
  const j = i + rows.length;
  const expected = kindMap.get(desired);
  assert(expected);
  const { evidence, score } = index.pair(i, j);
  const reverse = index.pair(j, i);
  assert.equal(score, reverse.score, id);
  assert.equal(evidence?.kind, reverse.evidence?.kind, id);
  const predicted = written.has(evidence?.kind) ? evidence.kind : "none";
  const outcome = expected === "none" ? (predicted === "none" ? "tn" : "fp")
    : predicted === "none" ? "fn" : predicted === expected ? "tp" : "wrongKind";
  return { id, focus, expected, predicted, outcome, score, label: evidence?.label ?? null };
});
const counts = Object.fromEntries(["tp", "tn", "fp", "fn", "wrongKind"].map(k =>
  [k, results.filter(r => r.outcome === k).length]));
const byKind = {};
for (const kind of written) {
  const subset = results.filter(r => r.expected === kind);
  byKind[kind] = { correct: subset.filter(r => r.predicted === kind).length, total: subset.length };
}
const exact = counts.tp + counts.tn;
console.log(JSON.stringify({ split, digest, notes: notes.length, judgedPairs: rows.length,
  allPairs: notes.length * (notes.length - 1) / 2, exact, counts, byKind, results }, null, 2));
