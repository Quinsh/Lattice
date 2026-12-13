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

const card = { width: 70, height: 36 };
const pin = (id: string, x: number) => ({ id, x, y: 0, ...card, pinned: true });
const link = (source: string, target: string, similarity: number) => ({ source, target, similarity });

it("uses strong matches beyond the graph limit for drag, release and reload", async () => {
  const engine = new LatticeSemanticEngine({
    similarityThreshold: 0, maxNominationsPerNote: 0, enableContextRules: false,
  });
  const notes = ["A", "B", "follower", "unrelated"].map(note);
  await engine.processNotes(notes);
  const cache = engine.exportCache();
  const coords = [[1, 0], [0, 1], [0.32, 0.9], [0, 0.09]];
  notes.forEach(({ id }, i) => {
    const v = cache.entries[id].vector;
    v.fill(0);
    const [x, y] = coords[i];
    v[0] = x;
    v[1] = y;
    v[i + 2] = Math.sqrt(1 - x * x - y * y);
  });
  engine.loadCache(cache);
  const graph = await engine.processNotes(notes);
  assert.deepEqual(graph.edges, []);
  assert.deepEqual(graph.clusters, []);
  assert.deepEqual(graph.pinCandidates?.get("B"), [{ id: "follower", similarity: 0.9, rawCosine: 0.9 }]);
  const sim = new SpaceSimulation([
    pin("A", 0), pin("B", 200),
    { ...card, id: "follower", x: 100, y: 80 },
    { ...card, id: "unrelated", x: -850, y: 200 },
  ], graph.edges, {
    mode: "space", pinCandidates: graph.pinCandidates, activeIds: new Set(["B"]),
  });
  for (let i = 0; i < 60; i++) {
    sim.nodes[1].x += 30;
    sim.step();
  }
  assert.ok(sim.nodes[2].x > 500, "should follow while dragging");
  const [a, b, follower, unrelated] = sim.settleAll();
  assert.equal(a.x, 0);
  assert.equal(b.x, 2000);
  assert.ok(follower.x > 1800);
  assert.deepEqual([unrelated.x, unrelated.y], [-850, 200]);

  const reload = await engine.processNotes(notes.map((n, i) => ({
    ...n, pinned: i < 2, position: { x: i * 2000, y: 0 },
  })));
  assert.ok(reload.nodes[2].position!.x > 1800);
  const released = new SpaceSimulation([a, { ...b, pinned: false }, follower, unrelated],
    graph.edges, { mode: "space", pinCandidates: graph.pinCandidates });
  assert.ok(released.settleAll()[2].x < 200, "unpinning B should restore A's influence");
});

for (const mode of ["space", "instant"] as const) {
  it(mode + " splits six mutually linked notes by strongest pin even for near ties", () => {
    const span = 5000;
    const scores = [[0.91, 0.32], [0.83, 0.41], [0.25, 0.89], [0.38, 0.81], [0.720001, 0.72], [0.74, 0.740001]];
    const group = scores.map((_, i) => ({
      id: String(i), x: 100 * Math.cos(i), y: 100 * Math.sin(i), ...card,
    }));
    const edges = scores.flatMap(([a, b], i) => [
      link("A", String(i), a), link("B", String(i), b),
      ...group.slice(i + 1).map(n => link(String(i), n.id, 0.65)),
    ]);
    const sim = new SpaceSimulation([pin("A", 0), pin("B", span), ...group], edges, {
      mode, activeIds: new Set(["B"]),
    });
    const [a, b, c, d, e, f, g, h] = sim.settleAll().map(n => n.x / span);
    assert.equal(a, 0);
    assert.equal(b, 1);
    assert.ok(c < 0.15 && d < 0.15 && e > 0.85 && f > 0.85);
    assert.ok(g < 0.15 && h > 0.85);
  });

  it(mode + " resists many weak pins and breaks three-way ties deterministically", () => {
    const cloud = Array.from({ length: 20 }, (_, i) => pin("weak" + i, 5000 + 100 * i));
    const n = { id: "n", x: 500, y: 100, ...card };
    const sole = new SpaceSimulation([n, pin("A", 0), ...cloud], [
      link("A", "n", 0.85), ...cloud.map(p => link(p.id, "n", 0.25)),
    ], { mode }).settleAll()[0];
    assert.ok(Math.abs(sole.x) < 150);
    const pins = [pin("A", -600), pin("B", 600), { ...pin("C", 0), y: 900 }];
    for (const order of [pins, [...pins].reverse()]) {
      const winner = new SpaceSimulation([n, ...order], order.map(p => link(p.id, "n", 0.7)),
        { mode }).settleAll()[0];
      assert.ok(Math.hypot(winner.x + 600, winner.y) < 150);
    }
  });
}

it("keeps a crowded group of followers readable after a long animated drag", () => {
  const group = Array.from({ length: 18 }, (_, i) => ({
    id: String(i), ...card, x: 800 + Math.round(100 * Math.cos(i)), y: Math.round(100 * Math.sin(i)),
  }));
  const edges = [
    ...group.map(n => link("A", n.id, 0.75)),
    ...group.flatMap((n, i) => group.slice(i + 1).map(m => link(n.id, m.id, 0.65))),
  ];
  const result = new SpaceSimulation([pin("A", 0), ...group], edges,
    { mode: "space", activeIds: new Set(["A"]) }).settleAll();
  for (const [i, a] of result.entries()) {
    for (const b of result.slice(i + 1)) {
      assert.ok(Math.abs(a.x - b.x) >= card.width || Math.abs(a.y - b.y) >= card.height);
    }
  }
});

it("can move around a fixed note when starting directly behind it", () => {
  for (const mode of ["instant", "space"] as const) {
    const sim = new SpaceSimulation([
      pin("A", 0), pin("B", 300), { ...card, id: "n", x: -100, y: 0 },
    ], [link("A", "n", 0.44), link("B", "n", 0.66)], { mode });
    assert.ok(sim.settleAll()[2].x > 150, mode);
  }
});

it("compares full precision scores before graph pruning or rounding", async () => {
  const notes = ["A", "B", "n"].map(note);
  for (const maxNominationsPerNote of [0, 3]) {
    const engine = new LatticeSemanticEngine({
      similarityThreshold: 0, maxNominationsPerNote, enableContextRules: false,
    });
    await engine.processNotes(notes);
    const cache = engine.exportCache();
    const coords = [[1, 0], [0, 1], [0.61, 0.610001]];
    for (const [i, { id }] of notes.entries()) {
      const v = cache.entries[id].vector;
      v.fill(0);
      const [x, y] = coords[i];
      v[0] = x;
      v[1] = y;
      v[2] = Math.sqrt(1 - x * x - y * y);
    }
    engine.loadCache(cache);
    const inputs = notes.map((n, i) => ({
      ...n, pinned: i === 0, position: { x: i === 1 ? 1600 : 0, y: 0 },
    }));
    const before = await engine.processNotes(inputs);
    assert.ok(before.nodes[2].position!.x < 200);
    inputs[1].pinned = true;
    const after = await engine.processNotes(inputs);
    assert.deepEqual(after.edges.map(e => e.similarity), maxNominationsPerNote ? [0.61, 0.61] : []);
    assert.ok(after.nodes[2].position!.x > 1400, "B wins despite identical rounded scores");
    inputs[1].pinned = false;
    const released = await engine.processNotes(inputs);
    assert.ok(released.nodes[2].position!.x < 200, "A wins after B is released");
  }
});

it("uses the higher text similarity to resolve a contextual tie", () => {
  const sim = new SpaceSimulation([
    pin("A", -900), pin("B", 900), { id: "n", ...card, x: 0, y: 0 },
  ], [], {
    mode: "space",
    pinCandidates: new Map([["n", [
      { id: "A", similarity: 0.65, rawCosine: 0.49 },
      { id: "B", similarity: 0.65, rawCosine: 0.51 },
    ]]]),
  });
  assert.ok(sim.settleAll()[2].x > 750);
});

// Measured sizes of two one-line cards, a pinned title and a released
// wikilink. The gap between the two blockers cannot fit the follower.
function blockedCards() {
  return [
    { id: "lower", x: 0, y: -19, width: 67.5, height: 24, pinned: true },
    { id: "upper", x: 0, y: 19, width: 67, height: 24, pinned: true },
    { id: "winner", x: 260, y: 0, width: 42.5, height: 24, pinned: true },
    { id: "follower", x: -92, y: 10, width: 75.5, height: 24, isNew: true },
  ];
}

for (const mode of ["instant", "space"] as const) {
  it(mode + " escapes two fixed blockers toward the unpruned near-tie winner", () => {
    const cards = blockedCards();
    cards.push({ ...cards[3], id: "unrelated", x: -980, y: -500 });
    const sim = new SpaceSimulation(cards, [], {
      mode, repulsionRange: 90, activeIds: new Set(["follower"]),
      pinCandidates: new Map([["follower", [
        { id: "winner", similarity: .610001, rawCosine: .610001 },
        { id: "lower", similarity: .61, rawCosine: .61 },
      ]]]),
    });
    const follower = sim.nodes[3];
    let lastStep = 0;
    while (!sim.settled) {
      const { x, y } = follower;
      sim.step();
      lastStep = Math.hypot(x - follower.x, y - follower.y);
    }
    assert.ok(follower.x > 145 && follower.x < 260);
    assert.ok(Math.abs(follower.y) < 20, "prefer the original side if clear");
    if (mode === "space") assert.ok(lastStep < 1, "no final-frame jump");
    for (const i of [0, 1, 2, 4]) {
      assert.deepEqual([sim.nodes[i].x, sim.nodes[i].y], [cards[i].x, cards[i].y]);
    }
  });
}

it("finishes an unrelated pair's motion before a blocked follower's final glide", () => {
  const pair = ["left", "right"].map((id, i) =>
    ({ id, width: 50, height: 24, x: i * 800, y: 1000, isNew: true }));
  const edges = [link("left", "right", .89)];
  const options = { mode: "space" as const, repulsionRange: 90, maxTicks: 100 };
  const alone = new SpaceSimulation(pair, edges, options).settleAll();
  const sim = new SpaceSimulation([...blockedCards(), ...pair],
    [...edges, link("follower", "winner", 1)], options);
  const result = sim.settleAll();
  assert.ok(sim.settled && sim.ticks === options.maxTicks);
  assert.ok(result[3].x > 145);
  assert.deepEqual(result.slice(4), alone);
});

it("treats Auto place pins as obstacles once their layout is final", () => {
  const [a, b, winner, follower] = blockedCards();
  const pins = [a, b, winner];
  const options = {
    repulsionRange: 90,
    kingAutoPlace: {
      kingIds: new Set(pins.map(n => n.id)), kingEdges: [link(a.id, b.id, .81)],
    },
  };
  const placed = new SpaceSimulation(pins, [], options).settleAll();
  const result = new SpaceSimulation([...pins, { ...follower, isNew: false }],
    [link(follower.id, winner.id, .92)], options).settleAll();
  assert.deepEqual(result.slice(0, 3), placed);
  assert.ok(result[3].x > (result[0].x + result[2].x) / 2);
});

it("reserves each retry position before the next blocked follower chooses", () => {
  const [a, b, winner, f] = blockedCards();
  const cards = [a, b, winner, f, { ...a, id: "a2", x: 520 }, { ...b, id: "b2", x: 520 },
    { ...f, id: "second", x: 612, savedX: f.x, savedY: f.y }];
  const edges = [f.id, "second"].map(id => link(id, winner.id, 1));
  const solve = () => new SpaceSimulation(cards, edges, { repulsionRange: 90 }).settleAll();
  const result = solve();
  assert.deepEqual(solve(), result);
  for (const follower of [result[3], result[6]]) {
    assert.ok(Math.hypot(follower.x - winner.x, follower.y - winner.y) < 110);
    for (const n of result) if (n !== follower) {
      assert.ok(Math.abs(follower.x - n.x) >= (follower.width + n.width) / 2 ||
        Math.abs(follower.y - n.y) >= (follower.height + n.height) / 2);
    }
  }
});

it("keeps occupied slots, sleeping followers and deliberate speed limits intact", () => {
  const cards = blockedCards();
  const edges = [link("follower", "winner", 1)];
  const sleeping = new SpaceSimulation(cards, edges, { activeIds: new Set() }).settleAll();
  assert.deepEqual([sleeping[3].x, sleeping[3].y], [-92, 10]);
  const limited = new SpaceSimulation(cards, edges, { maxStep: 1, maxTicks: 4 }).settleAll();
  assert.ok(Math.hypot(limited[3].x + 92, limited[3].y - 10) <= 4.001);
  const occupied = [[180, 0], [340, 0], [260, -46], [260, 46]].map(([x, y], i) =>
    ({ id: "resting" + i, x, y, width: 75, height: 24 }));
  const result = new SpaceSimulation([...cards, ...occupied], edges,
    { activeIds: new Set(["follower"]), repulsionRange: 90 }).settleAll();
  assert.deepEqual(result.slice(4).map(n => [n.x, n.y]), occupied.map(n => [n.x, n.y]));
  assert.ok(result[3].x < 0, "no clear place beside the winner");
});
