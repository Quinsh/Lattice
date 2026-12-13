import assert from "node:assert/strict";

export function validate({ notes, queries, related, unrelated, isolated }) {
  const exists = (key) => assert.ok(Object.hasOwn(notes, key), `Missing document ${key}`);
  for (const [kind, query, relevance] of queries) {
    assert.ok(kind && query.trim() && Object.keys(relevance).length);
    for (const [key, grade] of Object.entries(relevance)) {
      exists(key);
      assert.ok(grade === 1 || grade === 2);
    }
  }
  const seen = new Set();
  for (const [a, b] of [...related, ...unrelated]) {
    exists(a);
    exists(b);
    assert.notEqual(a, b);
    const key = pair(a, b);
    assert.ok(!seen.has(key), `Duplicate judgment ${key}`);
    seen.add(key);
  }
  for (const key of isolated) {
    exists(key);
    assert.ok(!related.flat().includes(key));
  }
}

const pair = (a, b) => [a, b].sort().join(" ");
const average = (numbers) => numbers.reduce((total, n) => total + n, 0) / numbers.length;
const dcg = (grades) => grades.reduce(
  (total, grade, i) => total + (2 ** grade - 1) / Math.log2(i + 2), 0,
);

export function queryMetrics(ranking, relevance) {
  const grades = ranking.map((id) => relevance[id] ?? 0);
  const ideal = Object.values(relevance).sort((a, b) => b - a);
  const first = grades.findIndex((grade) => grade > 0);
  const metrics = { mrr: first < 0 ? 0 : 1 / (first + 1) };
  for (const k of [3, 5]) {
    const top = grades.slice(0, k);
    const hits = top.filter(Boolean).length;
    metrics[`P@${k}`] = hits / k;
    metrics[`R@${k}`] = hits / ideal.length;
    metrics[`nDCG@${k}`] = dcg(top) / dcg(ideal.slice(0, k));
  }
  return metrics;
}

export function retrievalMetrics(queries, rankings) {
  assert.equal(rankings.length, queries.length);
  const metrics = rankings.map((ids, i) => {
    assert.equal(new Set(ids).size, ids.length, "Repeated search hit");
    return queryMetrics(ids, queries[i][2]);
  });
  const mean = (rows) => Object.fromEntries(
    Object.keys(metrics[0]).map((key) => [key, average(rows.map((row) => row[key]))]),
  );
  const byIntent = {};
  for (const intent of new Set(queries.map(([kind]) => kind))) {
    const rows = metrics.filter((_, i) => queries[i][0] === intent);
    byIntent[intent] = { count: rows.length, "nDCG@5": mean(rows)["nDCG@5"] };
  }
  return { ...mean(metrics), byIntent };
}

export function graphMetrics({ related, unrelated, isolated }, edges) {
  const observed = new Set(edges.map(([a, b]) => pair(a, b)));
  const adjacent = new Set(edges.flat());
  const match = ([a, b]) => observed.has(pair(a, b));
  const truePositives = related.filter(match).length;
  const falsePositives = unrelated.filter(match).length;
  const trueNegatives = unrelated.length - falsePositives;
  return {
    totalEdges: observed.size,
    truePositives,
    relatedPairs: related.length,
    falsePositives,
    unrelatedPairs: unrelated.length,
    judgedPairAccuracy: (truePositives + trueNegatives) / (related.length + unrelated.length),
    isolatedWithEdges: isolated.filter((id) => adjacent.has(id)).length,
    isolated: isolated.length,
  };
}
