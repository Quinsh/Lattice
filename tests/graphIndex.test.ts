import assert from "node:assert/strict";
import { it } from "node:test";
import { LatticeSemanticEngine, type AtomicNote } from "../src/engine/semanticEngine.ts";
import { SpaceSimulation } from "../src/engine/physics2d.ts";

function note(i: number, text: string): AtomicNote {
  return {
    id: "n" + String(i).padStart(3, "0"), text,
    date: "2026-02-01", isCompleted: false, isTask: false, captureOrder: i + 1,
  };
}

const topics = [
  "Proof by induction", "Train to Montréal", "Illustration class on Thursday",
  "Bakery reservation", "Pattern matching examples", "Read the new paper",
  "University thesis deadline", "Cognitive architecture project",
];

it("keeps bounded incremental nominations identical to a full recomputation", async () => {
  const config = { deferLayout: true, maxNominationsPerNote: 2 };
  const engine = new LatticeSemanticEngine(config);
  const notes = Array.from({ length: 150 }, (_, i) => note(i, topics[i % topics.length] + " " + (i % 17)));
  const check = async (label: string) => {
    const actual = await engine.processNotes(notes);
    const expected = await new LatticeSemanticEngine(config).processNotes(notes);
    assert.deepEqual(actual.edges, expected.edges, label);
    assert.deepEqual(actual.clusters, expected.clusters, label);
    for (const i of [0, 77, 116]) {
      const id = notes[i].id;
      const selection = new Map([notes[3], notes[9], notes[45]].map((n) => [n.id, n]));
      const filtered = expected.pinCandidates?.get(id)?.filter((entry) => selection.has(entry.id)) ?? [];
      assert.deepEqual(actual.pinCandidates?.get(id, selection) ?? [], filtered, label);
    }
  };
  await check("cold");
  await check("unchanged");
  notes[6] = { ...notes[6], text: topics[3] + " 4" };
  await check("formerly nominated document edited");
  notes.push(note(150, topics[3] + " 4"));
  await check("identical document appended");
  notes[47] = note(47, "Email the project team");
  notes[48] = note(48, "hello@example.test");
  await check("global recipient ambiguity changed");
  notes[49] = note(49, topics[0] + " #rare");
  notes[50] = note(50, topics[1] + " #rare");
  await check("global tag counts changed");
  notes[139] = note(139, "Reference [[n047]]");
  await check("explicit link");
  notes[54] = note(54, "Different unrelated thought");
  await check("unchanged explicit link during incremental update");
  notes[47] = note(47, "See also [[n139]]");
  await check("mutual explicit links");
  notes[138] = note(138, "See [[Duplicate title]]");
  notes[84] = note(84, "Duplicate title");
  await check("title reference");
  notes[83] = note(83, "Duplicate title");
  await check("title becomes ambiguous");
  notes.splice(9, 1);
  await check("deletion");
  notes.reverse();
  await check("reorder");
});

it("scores dynamic pins before nomination limits and preserves full precision in dense Spaces", async () => {
  const engine = new LatticeSemanticEngine({
    deferLayout: true, maxNominationsPerNote: 0, similarityThreshold: 0, enableContextRules: false,
  });
  const notes = Array.from({ length: 140 }, (_, i) => note(i, "Repeated note number " + i));
  await engine.processNotes(notes);
  const cache = engine.exportCache();
  const [a, b, floating] = notes;
  for (const [i, { id }] of notes.entries()) {
    const vector = cache.entries[id].vector;
    vector.fill(0);
    if (i === 2) {
      vector[0] = 0.61;
      vector[1] = 0.610001;
      vector[2] = Math.sqrt(1 - vector[0] ** 2 - vector[1] ** 2);
    } else vector[i] = 1;
  }
  engine.loadCache(cache);
  const graph = await engine.processNotes(notes);
  assert.equal(graph.edges.length, 0);
  const dynamic = graph.pinCandidates?.get(floating.id, new Map([[a.id, a], [b.id, b]]));
  assert.deepEqual(dynamic?.map((n) => n.id), [b.id, a.id]);
  assert.ok(dynamic![0].similarity > dynamic![1].similarity);
  const simulation = new SpaceSimulation([
    { id: a.id, pinned: true, x: -1000, y: 0, width: 50, height: 30 },
    { id: b.id, pinned: true, x: 1000, y: 0, width: 50, height: 30 },
    { id: floating.id, x: 0, y: 0, width: 50, height: 30 },
  ], graph.edges, { mode: "instant", pinCandidates: graph.pinCandidates });
  assert.ok(simulation.settleAll()[2].x > 800);
  assert.deepEqual(graph.pinCandidates?.get(floating.id, new Map([[a.id, a]]))?.map((n) => n.id), [a.id]);
});
