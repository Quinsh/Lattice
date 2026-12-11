import assert from "node:assert/strict";
import { it } from "node:test";
import { computeContextAttraction } from "../src/engine/contextScorer.ts";
import { SpaceSimulation } from "../src/engine/physics2d.ts";
import { LatticeSemanticEngine } from "../src/engine/semanticEngine.ts";
import type { AtomicNote } from "../src/engine/types.ts";

function note(text: string): AtomicNote {
  return { id: text, text, date: "2026-12-11", isTask: false, isCompleted: false };
}

it("does not confuse sentence openers with shared names", () => {
  const a = note("Reserve rail tickets");
  const b = note("Reserve camping gear");
  assert.equal(computeContextAttraction(a, b, [a, b]).score, 0);
  const c = note("Meet Helen");
  const d = note("Helen arrives tomorrow");
  assert.equal(computeContextAttraction(c, d, [c, d]).evidence?.kind, "shared-reference");
});

it("requires mutual nominations for marginal matches and keeps strong one-way links", async () => {
  // Use controlled cosine similarities so this test is independent of the backend.
  const engine = new LatticeSemanticEngine({
    maxNominationsPerNote: 1,
    similarityThreshold: 0,
    enableContextRules: false,
  });
  const notes = ["a", "b", "c", "d", "e", "f", "g"].map(note);
  await engine.processNotes(notes);
  const cache = engine.exportCache();
  // a/b and e/f are mutual. c and d nominate a. g falls below the floor.
  const coordinates = [[1, 0], [0.8, 0], [0.15, 0], [0.3, 0], [0, 1], [0, 0.15], [0, 0.05]];
  notes.forEach(({ id }, i) => {
    const v = cache.entries[id].vector;
    v.fill(0);
    const [x, y] = coordinates[i];
    v[0] = x;
    v[1] = y;
    v[i + 2] = Math.sqrt(1 - x * x - y * y);
  });
  engine.loadCache(cache);
  const graph = await engine.processNotes(notes);
  const expected = ["ab", "ad", "ef"];
  assert.deepEqual(graph.edges.map((e) => e.source + e.target), expected);
  const kings = await engine.computeKingEdges(notes);
  assert.deepEqual(kings.map((e) => e.source + e.target), expected);
});

it("honors explicit wikilinks even with no automatic nominations", async () => {
  const engine = new LatticeSemanticEngine({ maxNominationsPerNote: 0 });
  const graph = await engine.processNotes([note("See [[Atlas]]"), note("Atlas")]);
  assert.equal(graph.edges[0]?.evidence?.kind, "wikilink");
});

for (const mode of ["instant", "space"] as const) {
  it(`${mode} gives strong, weak and unrelated notes distinct distances to a pin`, () => {
    function distance(similarity: number) {
      const sim = new SpaceSimulation([
        { id: "a", width: 62, height: 26, x: 0, y: 0, pinned: true },
        { id: "b", width: 62, height: 26, x: 100, y: 0 },
      ], [{ source: "a", target: "b", similarity }], { mode });
      const [pin, other] = sim.settleAll();
      assert.deepEqual([pin.x, pin.y], [0, 0]);
      return other.x;
    }
    const strong = distance(0.65);
    const weak = distance(0.12);
    const unrelated = distance(0);
    assert.ok(strong >= 76 && strong + 30 < weak && weak + 25 < unrelated,
      JSON.stringify({ strong, weak, unrelated }));
  });

  it(`${mode} separates 12 pairs starting in a crowded grid`, () => {
    const nodes = Array.from({ length: 24 }, (_, i) => ({
      id: "n" + i, width: 60, height: 28,
      x: (i % 6) * 60, y: Math.floor(i / 6) * 30,
    }));
    const edges = nodes.slice(0, 12).map((n, i) => ({
      source: n.id, target: nodes[i + 12].id, similarity: 0.6,
    }));
    const result = new SpaceSimulation(nodes, edges, { mode }).settleAll();
    let correct = 0;
    for (const [i, a] of result.entries()) {
      const distance = (b: typeof a) => Math.hypot(a.x - b.x, a.y - b.y);
      const partner = result[(i + 12) % 24];
      const others = result.filter((b) => b !== a && b !== partner);
      if (distance(partner) < Math.min(...others.map(distance))) correct++;
      for (const b of result) {
        if (a !== b) assert.ok(Math.abs(a.x - b.x) >= 60 || Math.abs(a.y - b.y) >= 28);
      }
    }
    assert.ok(correct >= 20, `Only ${correct}/24 cards nearest their partner`);
  });
}
