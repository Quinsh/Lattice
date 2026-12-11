import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { estimateCardDimensions } from "../src/cards.ts";
import { computeContextAttraction } from "../src/engine/contextScorer.ts";
import {
  cosineSimilarity,
  LocalHybridEmbedder,
  prepareModelInput,
} from "../src/engine/embedder.ts";
import { SpaceSimulation, settleKingNodes2D } from "../src/engine/physics2d.ts";
import { LatticeSemanticEngine } from "../src/engine/semanticEngine.ts";
import type {
  AtomicNote,
  SemanticEdge,
  WorkspaceLayoutFile,
} from "../src/engine/types.ts";
import {
  clearSemanticCache,
  emptyLayout,
  ensureCaptureOrders,
  loadLayout,
  loadSemanticCache,
  pinNote,
  pinNotesBatch,
  saveLayout,
  saveSemanticCache,
  unpinNote,
} from "../src/layoutStore.ts";

const TEST_DATE = "2026-12-11";

function makeNote(
  id: string,
  text: string,
  date = TEST_DATE,
  extra: Partial<AtomicNote> = {},
): AtomicNote {
  return {
    id,
    text,
    previewText: text,
    date,
    isTask: false,
    isCompleted: false,
    ...extra,
  };
}

function centerDistance(a: AtomicNote, b: AtomicNote): number {
  assert.ok(a.position, `Expected position on note ${a.id}`);
  assert.ok(b.position, `Expected position on note ${b.id}`);
  return Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y);
}

function edgesFor(edges: readonly SemanticEdge[], noteId: string): SemanticEdge[] {
  return edges.filter((e) => e.source === noteId || e.target === noteId);
}

function edgeBetween(
  edges: readonly SemanticEdge[],
  idA: string,
  idB: string,
): SemanticEdge | undefined {
  return edges.find(
    (e) =>
      (e.source === idA && e.target === idB) ||
      (e.source === idB && e.target === idA),
  );
}

function assertNoAABBOverlaps(
  nodes: readonly AtomicNote[],
  gap = 14,
): void {
  for (let i = 0; i < nodes.length; i++) {
    const ni = nodes[i];
    assert.ok(ni.position, `Expected position on node ${ni.id}`);
    const dimsI = estimateCardDimensions(ni.previewText || ni.text);
    for (let j = i + 1; j < nodes.length; j++) {
      const nj = nodes[j];
      assert.ok(nj.position, `Expected position on node ${nj.id}`);
      const dimsJ = estimateCardDimensions(nj.previewText || nj.text);
      const dx = Math.abs(ni.position.x - nj.position.x);
      const dy = Math.abs(ni.position.y - nj.position.y);
      const overlaps =
        dx < (dimsI.width + dimsJ.width) / 2 + gap &&
        dy < (dimsI.height + dimsJ.height) / 2 + gap;
      assert.equal(
        overlaps,
        false,
        `AABB overlap detected between ${ni.id} ("${ni.text}") and ${nj.id} ("${nj.text}"): ` +
          `dx=${dx.toFixed(2)} (need >= ${((dimsI.width + dimsJ.width) / 2 + gap).toFixed(2)}), ` +
          `dy=${dy.toFixed(2)} (need >= ${((dimsI.height + dimsJ.height) / 2 + gap).toFixed(2)})`,
      );
    }
  }
}

async function addSequentially(
  engine: LatticeSemanticEngine,
  notesToAdd: readonly AtomicNote[],
  initialLayout: WorkspaceLayoutFile = emptyLayout(),
): Promise<{
  notes: AtomicNote[];
  layout: WorkspaceLayoutFile;
  lastResult: Awaited<ReturnType<LatticeSemanticEngine["processNotes"]>>;
}> {
  let layout = initialLayout;
  const added: AtomicNote[] = [];

  for (const rawNote of notesToAdd) {
    const candidateList = [...added, rawNote];
    const ensured = ensureCaptureOrders(candidateList, layout);
    layout = ensured.layout;
    const { node } = await engine.onNoteAdded(rawNote, added, layout);
    added.push(node);
  }

  const lastResult = await engine.processNotes(added, layout);
  return { notes: lastResult.nodes, layout, lastResult };
}

describe("Lattice Semantic Engine & 2D Physics Verification", () => {
  it("connects matching notes and kings in a Space across capture dates", async () => {
    const engine = new LatticeSemanticEngine();
    const text = "Book Boston train tickets";
    const notes = [
      makeNote("a", text),
      makeNote("b", text, "2026-12-10"),
      makeNote("c", text),
      makeNote("d", text, "2026-12-10"),
    ];
    const graph = await engine.processNotes(notes);
    const links = (edges: SemanticEdge[]) =>
      edges.map(({ source, target }) => [source, target]);
    const expected = [
      ["a", "b"], ["a", "c"], ["a", "d"],
      ["b", "c"], ["b", "d"], ["c", "d"],
    ];
    assert.deepEqual(links(graph.edges), expected);
    assert.deepEqual(links(await engine.computeKingEdges(notes)), expected);
    assert.equal(graph.clusters.length, 1);
    assert.equal(graph.clusters[0].size, 4);
    assert.ok(graph.clusters.every((c) => !("z" in c.centroid)));
  });

  it("reads legacy positions while preserving pins and cached embeddings", async () => {
    const dir = "legacy-layout-test";
    const note = makeNote("legacy", "Book Boston train tickets");
    const layout = pinNote(emptyLayout(), note.id, note.date, 32, -15);
    const original = { ...layout.notes.legacy };
    Object.assign(layout.notes.legacy, { z: 12 });
    await saveLayout(dir, layout);
    const loaded = await loadLayout(dir);
    assert.deepEqual(loaded.notes.legacy, original);

    const engine = new LatticeSemanticEngine();
    await engine.processNotes([note]);
    const cache = engine.exportCache();
    const position = { x: 5, y: 8, z: 20 };
    cache.entries.legacy.autoPosition = position;
    engine.loadCache(cache);
    assert.deepEqual(engine.exportCache().entries.legacy, {
      ...cache.entries.legacy,
      autoPosition: { x: 5, y: 8 },
    });
    const graph = await engine.processNotes([note], loaded);
    assert.equal(graph.nodes[0].pinned, true);
    assert.deepEqual(graph.nodes[0].position, { x: 32, y: -15 });
  });

  it("Test 1 — Four-Card Physics Prototype (Section 6.1)", async () => {
    const engine = new LatticeSemanticEngine();
    const coldmail = makeNote("n1", "write coldmail");
    const columbia = makeNote("n2", "kk3973@columbia.edu");
    const gmail = makeNote("n3", "closhuh@gmail.com");
    const coffee = makeNote("n4", "buy coffee filters");

    const { lastResult } = await addSequentially(engine, [
      coldmail,
      columbia,
      gmail,
      coffee,
    ]);

    const nodeById = new Map(lastResult.nodes.map((n) => [n.id, n]));
    const nCold = nodeById.get("n1")!;
    const nCol = nodeById.get("n2")!;
    const nGmail = nodeById.get("n3")!;
    const nCoffee = nodeById.get("n4")!;

    const edgeColdCol = edgeBetween(lastResult.edges, "n1", "n2");
    const edgeColdGmail = edgeBetween(lastResult.edges, "n1", "n3");
    assert.ok(edgeColdCol && edgeColdCol.similarity > 0);
    assert.ok(edgeColdGmail && edgeColdGmail.similarity > 0);

    assert.ok(nCold.clusterId, "write coldmail should belong to a cluster");
    assert.equal(nCol.clusterId, nCold.clusterId);
    assert.equal(nGmail.clusterId, nCold.clusterId);

    assert.equal(edgesFor(lastResult.edges, "n4").length, 0);
    assert.equal(nCoffee.clusterId, undefined);

    const distToCol = centerDistance(nCold, nCol);
    const distToGmail = centerDistance(nCold, nGmail);
    const distToCoffee = centerDistance(nCold, nCoffee);
    assert.ok(
      distToCol < distToCoffee,
      `Expected distance(coldmail, columbia)=${distToCol.toFixed(2)} < distance(coldmail, coffee)=${distToCoffee.toFixed(2)}`,
    );
    assert.ok(
      distToGmail < distToCoffee,
      `Expected distance(coldmail, gmail)=${distToGmail.toFixed(2)} < distance(coldmail, coffee)=${distToCoffee.toFixed(2)}`,
    );

    assertNoAABBOverlaps(lastResult.nodes, 14);

    // Active-neighborhood isolation: adding closhuh@gmail.com after buy coffee filters
    // is already placed on the plane moves buy coffee filters by < 5 plane units.
    const isoEngine = new LatticeSemanticEngine();
    let isoLayout = emptyLayout();
    const placed: AtomicNote[] = [];

    for (const note of [coldmail, columbia, coffee]) {
      const ensured = ensureCaptureOrders([...placed, note], isoLayout);
      isoLayout = ensured.layout;
      const { node } = await isoEngine.onNoteAdded(note, placed, isoLayout);
      placed.push(node);
    }

    const coffeeBefore = isoEngine.exportCache().entries[coffee.id]?.autoPosition;
    assert.ok(coffeeBefore, "Expected cached autoPosition for coffee before adding gmail");

    const ensuredAfter = ensureCaptureOrders([...placed, gmail], isoLayout);
    isoLayout = ensuredAfter.layout;
    await isoEngine.onNoteAdded(gmail, placed, isoLayout);

    const coffeeAfter = isoEngine.exportCache().entries[coffee.id]?.autoPosition;
    assert.ok(coffeeAfter, "Expected cached autoPosition for coffee after adding gmail");
    const coffeeDisplacement = Math.hypot(
      coffeeAfter.x - coffeeBefore.x,
      coffeeAfter.y - coffeeBefore.y,
    );
    assert.ok(
      coffeeDisplacement < 5,
      `Expected active-neighborhood isolation (coffee moved ${coffeeDisplacement.toFixed(3)} < 5)`,
    );
  });

  it("Test 2 — Three-Note Diagnostic, Shared Reference & Context Ambiguity (Section 3 & 6.3)", async () => {
    // 2a. Shared reference linking even with distractors present
    const engineRef = new LatticeSemanticEngine();
    const henry1 = makeNote("h1", "Email Henry Kim");
    const henry2 = makeNote("h2", "Henry Kim free tomorrow at 9");
    const d1 = makeNote("d1", "Buy coffee filters");
    const d2 = makeNote("d2", "Book Boston train");
    const d3 = makeNote("d3", "Prototype map view");

    const refNotes = [henry1, d1, d2, d3, henry2];
    const refLayout = ensureCaptureOrders(refNotes, emptyLayout()).layout;
    const refGraph = await engineRef.processNotes(refNotes, refLayout);
    const henryEdge = edgeBetween(refGraph.edges, "h1", "h2");
    assert.ok(henryEdge, "Expected edge between Email Henry Kim and Henry Kim free tomorrow at 9");
    assert.equal(henryEdge.evidence?.kind, "shared-reference");

    // 2b. Disqualifying recovery wording suppresses recipient-context link
    const engineRec = new LatticeSemanticEngine();
    const writeCold = makeNote("r1", "write coldmail");
    const recovery = makeNote("r2", "my recovery email is backup@example.com");
    const recNotes = [writeCold, recovery];
    const recLayout = ensureCaptureOrders(recNotes, emptyLayout()).layout;

    const directRecCtx = computeContextAttraction(
      { ...writeCold, captureOrder: 1 },
      { ...recovery, captureOrder: 2 },
      recNotes,
    );
    assert.equal(directRecCtx.score, 0);

    const recGraph = await engineRec.processNotes(recNotes, recLayout);
    assert.equal(
      edgeBetween(recGraph.edges, "r1", "r2"),
      undefined,
      "Disqualifying recovery wording must not create a link",
    );

    // 2c. Competing outreach tasks attenuate recipient-context score
    const outreachA = makeNote("c1", "write coldmail", TEST_DATE, {
      captureOrder: 1,
    });
    const outreachB = makeNote("c2", "email the landlord", TEST_DATE, {
      captureOrder: 2,
    });
    const recipient = makeNote("c3", "alex@example.com", TEST_DATE, {
      captureOrder: 3,
    });

    const unambiguousCtx = computeContextAttraction(
      outreachA,
      recipient,
      [outreachA, recipient],
    );
    const ambiguousCtx = computeContextAttraction(
      outreachA,
      recipient,
      [outreachA, outreachB, recipient],
    );
    assert.ok(unambiguousCtx.score > 0);
    assert.ok(ambiguousCtx.score > 0);
    assert.ok(
      ambiguousCtx.score < unambiguousCtx.score,
      `Expected competing task score ${ambiguousCtx.score} < unambiguous score ${unambiguousCtx.score}`,
    );

    const engineSingle = new LatticeSemanticEngine();
    const singleNotes = [
      makeNote("s1", "write coldmail"),
      makeNote("s2", "alex@example.com"),
    ];
    const singleGraph = await engineSingle.processNotes(
      singleNotes,
      ensureCaptureOrders(singleNotes, emptyLayout()).layout,
    );

    const engineCompeting = new LatticeSemanticEngine();
    const competingNotes = [
      makeNote("m1", "write coldmail"),
      makeNote("m2", "email the landlord"),
      makeNote("m3", "alex@example.com"),
    ];
    const competingGraph = await engineCompeting.processNotes(
      competingNotes,
      ensureCaptureOrders(competingNotes, emptyLayout()).layout,
    );

    const singleEdge = edgeBetween(singleGraph.edges, "s1", "s2");
    const competingEdge = edgeBetween(competingGraph.edges, "m1", "m3");
    assert.ok(singleEdge && competingEdge);
    assert.ok(
      competingEdge.similarity < singleEdge.similarity,
      `Expected competing edge similarity ${competingEdge.similarity} < single edge similarity ${singleEdge.similarity}`,
    );

    // 2d. Synonym semantic similarity test
    const embedder = new LocalHybridEmbedder();
    const vColdmail = embedder.embedSync(
      prepareModelInput(makeNote("syn1", "Write coldmail")),
    );
    const vDraft = embedder.embedSync(
      prepareModelInput(makeNote("syn2", "Draft an outreach email")),
    );
    const vCoffee = embedder.embedSync(
      prepareModelInput(makeNote("syn3", "Buy coffee filters")),
    );

    const simSyn = cosineSimilarity(vColdmail, vDraft);
    const simUnrelated = cosineSimilarity(vColdmail, vCoffee);
    assert.ok(
      simSyn > simUnrelated,
      `Expected synonym similarity ${simSyn.toFixed(4)} > unrelated similarity ${simUnrelated.toFixed(4)}`,
    );
  });

  it("Test 3 — Unbounded Neighborhood Growth (No 3-Note or 4-Cluster Cap)", async () => {
    const engine = new LatticeSemanticEngine();
    const travelTexts = [
      "Book Boston train",
      "Hotel near station",
      "Boston subway map",
      "Reserve rail seat",
      "Pack Boston luggage",
      "Confirm hotel room",
      "Metro to hotel",
      "Train arrival schedule",
      "Rail departure times",
      "Station platform gate",
      "Last train home",
    ];

    const rawNotes = travelTexts.map((t, i) => makeNote(`t${i + 1}`, t));
    const layout = ensureCaptureOrders(rawNotes, emptyLayout()).layout;
    const result = await engine.processNotes(rawNotes, layout);

    const clusterCounts = new Map<string, number>();
    for (const node of result.nodes) {
      if (node.clusterId) {
        clusterCounts.set(
          node.clusterId,
          (clusterCounts.get(node.clusterId) ?? 0) + 1,
        );
      }
    }

    const largestClusterSize = Math.max(0, ...clusterCounts.values());
    assert.ok(
      largestClusterSize >= 10,
      `Expected single connected component of >= 10 notes, got cluster sizes: ${JSON.stringify([...clusterCounts.entries()])}`,
    );

    assertNoAABBOverlaps(result.nodes, 14);
  });

  it("Test 4 — Incremental Replay, Manual Drag-to-Pin & Cache Rebuild Survival (Section 6.4)", async () => {
    const testDir = "test-workspace-6-4";
    await clearSemanticCache(testDir);

    const engine = new LatticeSemanticEngine();
    const bookTrain = makeNote("m1", "Book Boston train");
    const hotel = makeNote("m2", "Hotel near station");
    const coffee = makeNote("m3", "Coffee filters");
    const lastTrain = makeNote("m4", "Last train home");

    let { notes, layout, lastResult } = await addSequentially(engine, [
      bookTrain,
      hotel,
      coffee,
      lastTrain,
    ]);

    const initialEdge = edgeBetween(lastResult.edges, "m1", "m4");
    assert.ok(
      initialEdge && initialEdge.similarity > 0,
      "Expected Last train home to link to Book Boston train",
    );

    const nodeBeforePin = new Map(lastResult.nodes.map((n) => [n.id, n]));
    assert.equal(edgesFor(lastResult.edges, "m3").length, 0);

    // Pin "Last train home" to (280, 190)
    layout = pinNote(layout, "m4", TEST_DATE, 280, 190);
    const afterPin = await engine.processNotes(notes, layout);
    const pinnedNode = afterPin.nodes.find((n) => n.id === "m4")!;
    assert.equal(pinnedNode.pinned, true);
    assert.deepEqual(
      { x: pinnedNode.position?.x, y: pinnedNode.position?.y },
      { x: 280, y: 190 },
    );
    assert.ok(
      edgeBetween(afterPin.edges, "m1", "m4"),
      "Expected semantic edge between Last train home and Book Boston train after pin",
    );

    // Persist and clear cache, then rebuildCache
    await saveSemanticCache(testDir, engine.exportCache());
    assert.ok(await loadSemanticCache(testDir));
    await clearSemanticCache(testDir);
    assert.equal(await loadSemanticCache(testDir), null);

    const afterRebuild = await engine.rebuildCache(afterPin.nodes, layout);
    const rebuiltPinned = afterRebuild.nodes.find((n) => n.id === "m4")!;
    assert.equal(rebuiltPinned.pinned, true);
    assert.deepEqual(
      { x: rebuiltPinned.position?.x, y: rebuiltPinned.position?.y },
      { x: 280, y: 190 },
    );

    const rebuiltEdge = edgeBetween(afterRebuild.edges, "m1", "m4");
    assert.ok(
      rebuiltEdge && rebuiltEdge.similarity > 0,
      "Expected semantic edge between Last train home and Book Boston train to survive rebuildCache",
    );

    const rebuiltCoffee = afterRebuild.nodes.find((n) => n.id === "m3")!;
    assert.equal(edgesFor(afterRebuild.edges, "m3").length, 0);
    assert.equal(rebuiltCoffee.clusterId, undefined);

    const unpinnedAfterRebuild = afterRebuild.nodes.filter((n) => !n.pinned);
    assertNoAABBOverlaps(unpinnedAfterRebuild, 14);

    // Unpin "Last train home" and re-run onNoteAdded: when Book Boston train
    // is anchored near (0, 0), releasing Last train home from (280, 190) lets
    // it float back into its neighborhood.
    layout = pinNote(layout, "m1", TEST_DATE, 0, 0);
    const farDistToBook = Math.hypot(280 - 0, 190 - 0);

    layout = unpinNote(layout, "m4");
    const others = afterRebuild.nodes
      .filter((n) => n.id !== "m4")
      .map((n) =>
        n.id === "m1"
          ? { ...n, pinned: true, position: { x: 0, y: 0 } }
          : n,
      );
    const unpinnedAddResult = await engine.onNoteAdded(
      { ...rebuiltPinned, pinned: false, position: undefined },
      others,
      layout,
    );

    assert.equal(unpinnedAddResult.node.pinned, false);
    const settledAfterUnpin = await engine.processNotes(
      [...others, unpinnedAddResult.node],
      layout,
    );
    const bookFinal = settledAfterUnpin.nodes.find((n) => n.id === "m1")!;
    const lastTrainFinal = settledAfterUnpin.nodes.find((n) => n.id === "m4")!;
    assert.equal(lastTrainFinal.pinned, false);

    const finalDistToBook = centerDistance(lastTrainFinal, bookFinal);
    assert.ok(
      finalDistToBook < farDistToBook * 0.6,
      `Expected unpinned Last train home to float back toward Book Boston train: ` +
        `${finalDistToBook.toFixed(2)} < ${(farDistToBook * 0.6).toFixed(2)}`,
    );

    // Keep reference to nodeBeforePin so we can verify original neighborhood was valid
    assert.ok(nodeBeforePin.get("m4")?.position);
  });

  it("Test 5 — Unlinked Push Apart & Moderate-Edge Pull Together", () => {
    // 1. Unlinked cards starting 34 units apart visibly push apart (> 120 units)
    const unlinkedNodes = [
      { id: "u1", x: 0, y: 0, width: 52, height: 28, isNew: false },
      { id: "u2", x: 34, y: 0, width: 52, height: 28, isNew: true },
    ];
    const pushSim = new SpaceSimulation(unlinkedNodes, [], {
      activeIds: new Set(["u1", "u2"]),
      collisionStrength: 0.24,
      damping: 0.76,
      maxTicks: 180,
    });
    const pushed = pushSim.settleAll();
    const pushedDist = Math.hypot(
      pushed[1].x - pushed[0].x,
      pushed[1].y - pushed[0].y,
    );
    assert.ok(
      pushedDist > 120,
      `Expected unlinked cards starting 34 units apart to push apart > 120 units (got ${pushedDist.toFixed(2)})`,
    );

    // 2. Linked cards starting 200 units apart visibly pull together (< 110 units)
    // even at moderate similarity (0.3) without repulsion blocking attraction.
    const linkedNodes = [
      { id: "l1", x: -100, y: 0, width: 52, height: 28, isNew: false },
      { id: "l2", x: 100, y: 0, width: 52, height: 28, isNew: true },
    ];
    const pullSim = new SpaceSimulation(
      linkedNodes,
      [{ source: "l1", target: "l2", similarity: 0.3 }],
      {
        activeIds: new Set(["l1", "l2"]),
        collisionStrength: 0.24,
        damping: 0.76,
        maxTicks: 180,
      },
    );
    const pulled = pullSim.settleAll();
    const pulledDist = Math.hypot(
      pulled[1].x - pulled[0].x,
      pulled[1].y - pulled[0].y,
    );
    assert.ok(
      pulledDist < 110,
      `Expected linked cards (sim=0.3) starting 200 units apart to pull < 110 units (got ${pulledDist.toFixed(2)})`,
    );
  });

  it("Test 6 — Space-Drift Smoothness, Long Coasting Tail & 120Hz Time-Step Invariance", () => {
    // 1. Overlapping unlinked cards in space mode glide gently without jumping,
    // coasting >= 120 ticks (>= 2.0s at 60Hz) and finishing with zero overlap.
    const pushNodes = [
      { id: "s1", x: -10, y: 0, width: 52, height: 28, isNew: false },
      { id: "s2", x: 10, y: 0, width: 52, height: 28, isNew: true },
    ];
    const pushSim = new SpaceSimulation(pushNodes, [], {
      mode: "space",
      activeIds: new Set(["s1", "s2"]),
    });
    let maxStep = 0;
    while (!pushSim.settled) {
      const prev = pushSim.nodes.map((n) => ({ x: n.x, y: n.y }));
      pushSim.step(1);
      for (let i = 0; i < pushSim.nodes.length; i++) {
        maxStep = Math.max(
          maxStep,
          Math.hypot(pushSim.nodes[i].x - prev[i].x, pushSim.nodes[i].y - prev[i].y),
        );
      }
    }
    const pushFinalDist = Math.hypot(
      pushSim.nodes[1].x - pushSim.nodes[0].x,
      pushSim.nodes[1].y - pushSim.nodes[0].y,
    );
    assert.ok(
      maxStep <= 2.5,
      `Expected space mode max single-frame step <= 2.5 units (got ${maxStep.toFixed(3)})`,
    );
    assert.ok(
      pushSim.ticks >= 120,
      `Expected space mode to coast >= 120 ticks (got ${pushSim.ticks})`,
    );
    assert.ok(
      pushFinalDist > 120,
      `Expected overlapping unlinked space cards to drift apart > 120 units (got ${pushFinalDist.toFixed(2)})`,
    );

    // 2. Linked cards starting 200 units apart pull gently with zero-G coasting.
    const pullNodes = [
      { id: "p1", x: -100, y: 0, width: 52, height: 28, isNew: false },
      { id: "p2", x: 100, y: 0, width: 52, height: 28, isNew: true },
    ];
    const pullSim = new SpaceSimulation(
      pullNodes,
      [{ source: "p1", target: "p2", similarity: 0.45 }],
      { mode: "space", activeIds: new Set(["p1", "p2"]) },
    );
    let maxPullStep = 0;
    while (!pullSim.settled) {
      const prev = pullSim.nodes.map((n) => ({ x: n.x, y: n.y }));
      pullSim.step(1);
      for (let i = 0; i < pullSim.nodes.length; i++) {
        maxPullStep = Math.max(
          maxPullStep,
          Math.hypot(pullSim.nodes[i].x - prev[i].x, pullSim.nodes[i].y - prev[i].y),
        );
      }
    }
    const pullFinalDist = Math.hypot(
      pullSim.nodes[1].x - pullSim.nodes[0].x,
      pullSim.nodes[1].y - pullSim.nodes[0].y,
    );
    assert.ok(
      maxPullStep <= 2.5,
      `Expected linked space mode max step <= 2.5 units (got ${maxPullStep.toFixed(3)})`,
    );
    assert.ok(
      pullSim.ticks >= 120,
      `Expected linked space mode to coast >= 120 ticks (got ${pullSim.ticks})`,
    );
    assert.ok(
      pullFinalDist >= 64 && pullFinalDist < 105,
      `Expected linked space cards to dock cleanly without overlap (got ${pullFinalDist.toFixed(2)})`,
    );

    // 3. 120Hz (dtScale = 0.5 x 240 steps) matches 60Hz (dtScale = 1.0 x 120 steps) within < 3 units.
    const sim60 = new SpaceSimulation(
      [
        { id: "a", x: -90, y: 0, width: 52, height: 28, isNew: false },
        { id: "b", x: 90, y: 0, width: 52, height: 28, isNew: true },
      ],
      [{ source: "a", target: "b", similarity: 0.5 }],
      { mode: "space", activeIds: new Set(["a", "b"]) },
    );
    const sim120 = new SpaceSimulation(
      [
        { id: "a", x: -90, y: 0, width: 52, height: 28, isNew: false },
        { id: "b", x: 90, y: 0, width: 52, height: 28, isNew: true },
      ],
      [{ source: "a", target: "b", similarity: 0.5 }],
      { mode: "space", activeIds: new Set(["a", "b"]) },
    );
    for (let i = 0; i < 120; i++) sim60.step(1.0);
    for (let i = 0; i < 240; i++) sim120.step(0.5);
    const d60 = Math.hypot(sim60.nodes[1].x - sim60.nodes[0].x, sim60.nodes[1].y - sim60.nodes[0].y);
    const d120 = Math.hypot(sim120.nodes[1].x - sim120.nodes[0].x, sim120.nodes[1].y - sim120.nodes[0].y);
    assert.ok(
      Math.abs(d60 - d120) < 3,
      `Expected 60Hz and 120Hz trajectories to match within < 3 units (60Hz=${d60.toFixed(2)}, 120Hz=${d120.toFixed(2)})`,
    );
  });

  it("Test 7 — King-Node Auto-Place Semantic Equilibrium & Bounded Repulsion", async () => {
    const engine = new LatticeSemanticEngine();
    const k1 = makeNote("k1", "Book Boston train", TEST_DATE, {
      pinned: true,
      position: { x: -220, y: 120 },
    });
    const k2 = makeNote("k2", "Last train home", TEST_DATE, {
      pinned: true,
      position: { x: 220, y: -130 },
    });
    const k3 = makeNote("k3", "Buy coffee filters", TEST_DATE, {
      pinned: true,
      position: { x: 0, y: 10 },
    });
    const f1 = makeNote("f1", "kk3973@columbia.edu", TEST_DATE, {
      pinned: false,
    });
    const f2 = makeNote("f2", "Hotel near station", TEST_DATE, {
      pinned: false,
    });

    let layout = emptyLayout();
    const ordered = ensureCaptureOrders([k1, k2, k3, f1, f2], layout);
    layout = ordered.layout;
    layout = pinNotesBatch(layout, [
      { id: "k1", date: TEST_DATE, x: -220, y: 120 },
      { id: "k2", date: TEST_DATE, x: 220, y: -130 },
      { id: "k3", date: TEST_DATE, x: 0, y: 10 },
    ]);

    const graph = await engine.processNotes([k1, k2, k3, f1, f2], layout);
    const kingNotes = graph.nodes.filter((n) => n.pinned);
    const kingEdges = await engine.computeKingEdges(kingNotes);

    assert.ok(
      edgeBetween(kingEdges, "k1", "k2"),
      "Expected positive King-to-King edge between Book Boston train and Last train home",
    );
    assert.equal(
      edgesFor(kingEdges, "k3").length,
      0,
      "Expected Buy coffee filters to have 0 King edges",
    );

    const kingIds = new Set(["k1", "k2", "k3"]);
    const simNodes = graph.nodes.map((n) => {
      const dims = estimateCardDimensions(n.previewText || n.text);
      return {
        id: n.id,
        x: n.position!.x,
        y: n.position!.y,
        width: dims.width,
        height: dims.height,
        pinned: Boolean(n.pinned),
        hasSavedPosition: true,
        isNew: false,
        savedX: n.position!.x,
        savedY: n.position!.y,
      };
    });

    const sim = new SpaceSimulation(simNodes, graph.edges, {
      mode: "space",
      kingAutoPlace: { kingIds, kingEdges },
    });
    let maxKingStep = 0;
    while (!sim.settled) {
      const prev = sim.nodes.map((n) => ({ x: n.x, y: n.y }));
      sim.step(1);
      for (let i = 0; i < sim.nodes.length; i++) {
        if (kingIds.has(sim.nodes[i].id)) {
          maxKingStep = Math.max(
            maxKingStep,
            Math.hypot(sim.nodes[i].x - prev[i].x, sim.nodes[i].y - prev[i].y),
          );
        }
      }
    }

    assert.equal(sim.settled, true);
    assert.ok(
      maxKingStep <= 2.5,
      `Expected smooth King motion maxStep <= 2.5 (got ${maxKingStep.toFixed(3)})`,
    );

    const nk1 = sim.nodes.find((n) => n.id === "k1")!;
    const nk2 = sim.nodes.find((n) => n.id === "k2")!;
    const nk3 = sim.nodes.find((n) => n.id === "k3")!;

    const relatedDist = Math.hypot(nk1.x - nk2.x, nk1.y - nk2.y);
    const unrelatedDist1 = Math.hypot(nk1.x - nk3.x, nk1.y - nk3.y);
    const unrelatedDist2 = Math.hypot(nk2.x - nk3.x, nk2.y - nk3.y);

    assert.ok(
      relatedDist < 135,
      `Expected related Kings k1 and k2 to pull together < 135 units (got ${relatedDist.toFixed(2)})`,
    );
    assert.ok(
      unrelatedDist1 > 155 && unrelatedDist2 > 155,
      `Expected unrelated King k3 to stay separated > 155 units (got ${unrelatedDist1.toFixed(2)}, ${unrelatedDist2.toFixed(2)})`,
    );
    assert.ok(
      unrelatedDist1 < 320 && unrelatedDist2 < 320,
      `Expected unrelated King k3 to reach bounded equilibrium < 320 units (got ${unrelatedDist1.toFixed(2)}, ${unrelatedDist2.toFixed(2)})`,
    );

    // Verify settleKingNodes2D helper & batch pin persistence
    const helperRes = settleKingNodes2D(simNodes, graph.edges, kingIds, kingEdges);
    assert.equal(helperRes.settled, true);

    const updatedLayout = pinNotesBatch(layout, [
      { id: "k1", date: TEST_DATE, x: nk1.x, y: nk1.y },
      { id: "k2", date: TEST_DATE, x: nk2.x, y: nk2.y },
      { id: "k3", date: TEST_DATE, x: nk3.x, y: nk3.y },
    ]);
    for (const id of ["k1", "k2", "k3"]) {
      assert.equal(updatedLayout.notes[id]?.pinned, true);
    }
    assert.equal(updatedLayout.notes.k1.x, nk1.x);
    assert.equal(updatedLayout.notes.k2.x, nk2.x);
    assert.equal(updatedLayout.notes.k3.x, nk3.x);
  });

  it("Test 8 — Customizable Node & King Distance Scaling (Expand & Contract)", () => {
    const runFloatingScale = (scale: number) => {
      const nodes = [
        { id: "n1", x: -60, y: 0, width: 52, height: 28, isNew: false },
        { id: "n2", x: 60, y: 0, width: 52, height: 28, isNew: false },
        { id: "n3", x: 0, y: 75, width: 52, height: 28, isNew: false },
      ];
      const edges = [{ source: "n1", target: "n2", similarity: 0.55 }];
      const sim = new SpaceSimulation(nodes, edges, {
        mode: "instant",
        nodeDistanceScale: scale,
        rebalanceSpacing: true,
      });
      sim.settleAll();
      // Verify zero AABB overlaps even at contracted scale (gap >= 8)
      const minGap = Math.max(8, Math.round(14 * Math.min(scale, 1.8)));
      for (let i = 0; i < sim.nodes.length; i++) {
        for (let j = i + 1; j < sim.nodes.length; j++) {
          const a = sim.nodes[i];
          const b = sim.nodes[j];
          const ox = (a.width + b.width) / 2 + minGap - Math.abs(a.x - b.x);
          const oy = (a.height + b.height) / 2 + minGap - Math.abs(a.y - b.y);
          assert.equal(
            ox > 0.1 && oy > 0.1,
            false,
            `Unexpected overlap at nodeDistanceScale=${scale} between ${a.id} and ${b.id}`,
          );
        }
      }
      const linkedDist = Math.hypot(
        sim.nodes[1].x - sim.nodes[0].x,
        sim.nodes[1].y - sim.nodes[0].y,
      );
      const unlinkedDist = Math.hypot(
        sim.nodes[2].x - sim.nodes[0].x,
        sim.nodes[2].y - sim.nodes[0].y,
      );
      return { linkedDist, unlinkedDist };
    };

    const floatContracted = runFloatingScale(0.6);
    const floatDefault = runFloatingScale(1.0);
    const floatExpanded = runFloatingScale(2.0);

    assert.ok(
      floatContracted.linkedDist < floatDefault.linkedDist &&
        floatDefault.linkedDist < floatExpanded.linkedDist,
      `Expected linked floating spacing to scale monotonically: ` +
        `${floatContracted.linkedDist.toFixed(1)} < ${floatDefault.linkedDist.toFixed(1)} < ${floatExpanded.linkedDist.toFixed(1)}`,
    );
    assert.ok(
      floatContracted.unlinkedDist < floatDefault.unlinkedDist &&
        floatDefault.unlinkedDist < floatExpanded.unlinkedDist,
      `Expected unlinked floating spacing to scale monotonically: ` +
        `${floatContracted.unlinkedDist.toFixed(1)} < ${floatDefault.unlinkedDist.toFixed(1)} < ${floatExpanded.unlinkedDist.toFixed(1)}`,
    );

    const runKingScale = (scale: number) => {
      const kingIds = new Set(["k1", "k2", "k3"]);
      const kingNodes = [
        { id: "k1", x: -100, y: 60, width: 54, height: 28, pinned: true },
        { id: "k2", x: 100, y: -60, width: 54, height: 28, pinned: true },
        { id: "k3", x: 0, y: 10, width: 54, height: 28, pinned: true },
      ];
      const kingEdges = [{ source: "k1", target: "k2", similarity: 0.65 }];
      const res = settleKingNodes2D(kingNodes, [], kingIds, kingEdges, {
        mode: "space",
        kingAutoPlace: { kingIds, kingEdges, kingDistanceScale: scale },
      });
      assert.equal(res.settled, true);
      const rel = Math.hypot(
        res.nodes[1].x - res.nodes[0].x,
        res.nodes[1].y - res.nodes[0].y,
      );
      const unrel = Math.hypot(
        res.nodes[2].x - res.nodes[0].x,
        res.nodes[2].y - res.nodes[0].y,
      );
      return { rel, unrel };
    };

    const kingContracted = runKingScale(0.6);
    const kingDefault = runKingScale(1.0);
    const kingExpanded = runKingScale(2.0);

    assert.ok(
      kingContracted.rel < kingDefault.rel && kingDefault.rel < kingExpanded.rel,
      `Expected related King spacing to scale monotonically: ` +
        `${kingContracted.rel.toFixed(1)} < ${kingDefault.rel.toFixed(1)} < ${kingExpanded.rel.toFixed(1)}`,
    );
    assert.ok(
      kingContracted.unrel < kingDefault.unrel &&
        kingDefault.unrel < kingExpanded.unrel,
      `Expected unrelated King spacing to scale monotonically: ` +
        `${kingContracted.unrel.toFixed(1)} < ${kingDefault.unrel.toFixed(1)} < ${kingExpanded.unrel.toFixed(1)}`,
    );
  });
});
