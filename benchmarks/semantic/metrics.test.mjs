import assert from "node:assert/strict";
import { it } from "node:test";
import { graphMetrics, queryMetrics, validate } from "./metrics.mjs";
import * as dev from "./dev.mjs";
import * as heldOut from "./held-out.mjs";

it("keeps both judgment sets internally consistent and disjoint", () => {
  validate(dev);
  validate(heldOut);
  const docs = [...Object.values(dev.notes), ...Object.values(heldOut.notes)];
  assert.equal(new Set(docs).size, docs.length);
  const queries = [...dev.queries, ...heldOut.queries].map(([, q]) => q);
  assert.equal(new Set(queries).size, queries.length);
});

it("uses absolute K, binary relevance for recall, and graded discounting", () => {
  const perfect = queryMetrics(["a", "b"], { a: 2, b: 1 });
  assert.equal(perfect["P@3"], 2 / 3);
  assert.equal(perfect["R@5"], 1);
  assert.equal(perfect["nDCG@3"], 1);
  const partial = queryMetrics(["x", "b"], { a: 2, b: 1 });
  assert.equal(partial.mrr, 0.5);
  assert.equal(partial["R@3"], 0.5);
  assert.equal(partial["nDCG@5"], (1 / Math.log2(3)) / (3 + 1 / Math.log2(3)));
  assert.equal(queryMetrics([], { a: 1 }).mrr, 0);
});

it("counts only labeled pairs and still records incidence on isolated notes", () => {
  const pairs = { related: [["a", "b"]], unrelated: [["b", "c"]], isolated: ["x"] };
  const metrics = graphMetrics(pairs, [["b", "a"], ["x", "d"]]);
  assert.equal(metrics.judgedPairAccuracy, 1);
  assert.equal(metrics.falsePositives, 0);
  assert.equal(metrics.isolatedWithEdges, 1);
});
