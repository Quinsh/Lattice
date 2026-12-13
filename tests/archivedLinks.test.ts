import assert from "node:assert/strict";
import { it } from "node:test";
import { createWikilinkIndex } from "../src/engine/wikilinks.ts";
import { LatticeSemanticEngine, type AtomicNote, type SemanticEdge } from "../src/engine/semanticEngine.ts";
import { completeLink, matchingTitles, openLinkRange } from "../src/linkCompletion.ts";
import { emptyLayout, ensureCaptureOrders } from "../src/layoutStore.ts";
import { parse } from "../src/storage.ts";

const budget = "2026-12-01@1", cuts = "2026-12-01@2", meeting = "2026-12-01@3";
const corpus = (a = "Budget", b = "Budget cuts", target = "Budget") => parse({
  [budget]: "# " + a, [cuts]: "# " + b, [meeting]: "# Meeting notes\n\nSee [[" + target + "]]",
});

it("reserves archived IDs, titles, flattened text and shorthand without exposing archived notes", () => {
  for (const [hidden, sibling, target] of [
    ["Budget", "Budget cuts", "Budget"],
    ["Budget", "Budget", "ＢＵＤＧＥＴ"],
    ["Budget plans", "Budget cuts", "Budget"],
    ["Budget\n\nPlans", "Budget plans today", "Budget plans"],
    ["Budget", budget, budget + "|Original"],
  ]) {
    const [archived, active, source] = corpus(hidden, sibling, target);
    const links = createWikilinkIndex([active, source], [archived]);
    assert.equal(links.resolve(target.split("|")[0]), undefined);
    assert.equal(links.resolve(cuts), active);
    assert.deepEqual(links.outgoing(meeting), []);
    assert.deepEqual(links.incoming(cuts), []);
    assert.deepEqual(links.incoming(budget), []);
    assert.equal(links.reference(meeting, cuts), undefined);
  }
  const [hidden, sibling, source] = corpus("Budget\n\n[[Budget cuts]]");
  assert.deepEqual(createWikilinkIndex([sibling, source], [hidden]).incoming(cuts), []);
  assert.equal(createWikilinkIndex([sibling, source]).resolve("Budget"), sibling);
  assert.deepEqual(createWikilinkIndex([hidden, sibling, source]).incoming(budget), [source]);
});

it("anchors explicit completions through new competitors, renames and archives", () => {
  function insert(notes: AtomicNote[], id: string) {
    const choice = matchingTitles(notes, emptyLayout(), meeting, "").find(note => note.id === id)!;
    return completeLink(openLinkRange("[[", 2, 2)!, choice).insert;
  }
  const notes = corpus();
  assert.equal(insert(notes, budget), "[[" + budget + "|Budget]]");
  assert.equal(insert(notes, cuts), "[[" + cuts + "|Budget cuts]]");
  assert.equal(insert(corpus("Budget", "Budgeting"), budget), "[[" + budget + "|Budget]]");
  assert.equal(insert(corpus("Budget", "Ｂｕｄｇｅｔ—draft"), budget), "[[" + budget + "|Budget]]");
  const [hidden, active] = corpus("Budget", "Budget");
  assert.equal(createWikilinkIndex([active], [hidden]).title("Budget"), active);
  assert.equal(insert([active], cuts), "[[" + cuts + "|Budget]]");
  const renamed = corpus("Forecast", "Budget cuts", budget + "|Budget");
  assert.deepEqual(createWikilinkIndex(renamed).outgoing(meeting), [renamed[0]]);
});

const opts = { deferLayout: true, modelId: "local-hybrid-v2" as const, similarityThreshold: 1 };
const explicit = (edges: SemanticEdge[]) => edges.filter(e => e.evidence?.kind === "wikilink")
  .map(e => [e.source, e.target]);

it("keeps graph, pin candidates and Auto place aligned with backlinks over archive, rebuild and restore", async () => {
  const engine = new LatticeSemanticEngine(opts);
  const all = corpus(), active = all.slice(1);
  const { layout } = ensureCaptureOrders(all, emptyLayout());
  const expected = [[budget, meeting]];
  const full = await engine.processNotes(all, layout, undefined, createWikilinkIndex(all));
  assert.deepEqual(explicit(full.edges), expected);
  assert.deepEqual(explicit(await engine.computeKingEdges(active)), []);
  layout.notes[budget].archivedAt = 1;
  const links = createWikilinkIndex(active, [all[0]]);
  const after = await engine.processNotes(active, layout, undefined, links);
  assert.deepEqual(explicit(after.edges), []);
  assert.equal(after.pinCandidates?.get(meeting), undefined);
  assert.deepEqual(explicit(await engine.computeKingEdges(active)), []);
  const rebuilt = await engine.rebuildCache(active, layout, undefined, Symbol(), links);
  assert.deepEqual(explicit(rebuilt.edges), []);
  assert.deepEqual(Object.keys(engine.exportCache().entries), [cuts, meeting]);
  delete layout.notes[budget].archivedAt;
  const restored = await engine.processNotes(all, layout, undefined, createWikilinkIndex(all));
  assert.deepEqual(explicit(restored.edges), expected);
  assert.deepEqual(explicit(await engine.computeKingEdges([all[0], all[2]])), expected);
});

it("retires a false settled edge on warm open without invalidating unrelated Spaces or embeddings", async () => {
  const [hidden, sibling, source] = corpus(), notes = [sibling, source];
  const { layout } = ensureCaptureOrders([hidden, ...notes], emptyLayout());
  layout.notes[budget].archivedAt = 1;
  const positions = { [cuts]: { x: 20, y: 35 }, [meeting]: { x: 42, y: -7 } };
  const old = new LatticeSemanticEngine(opts);
  await old.processNotes(notes, layout);
  old.updateAutoPositions(positions, layout);
  const cache = old.exportCache();
  const fresh = new LatticeSemanticEngine(opts, cache);
  const links = createWikilinkIndex(notes, [hidden]);
  const corrected = await fresh.restoreNotes(notes, layout, undefined, links);
  assert.ok(corrected?.nodes.every(n => n.layoutChanged));
  assert.deepEqual(explicit(corrected.edges), []);
  assert.deepEqual(explicit(await fresh.computeKingEdges(notes)), []);
  assert.deepEqual(fresh.exportCache().entries, cache.entries);
  fresh.updateAutoPositions(positions, layout);
  const warm = new LatticeSemanticEngine(opts, fresh.exportCache());
  const reopened = await warm.restoreNotes(notes, layout, undefined, links);
  assert.ok(reopened?.nodes.every(n => !n.layoutChanged));
  const unrelated = new LatticeSemanticEngine(opts, cache);
  const control = await unrelated.restoreNotes(notes, layout, undefined,
    createWikilinkIndex(notes, [corpus("Unrelated")[0]]));
  assert.ok(control?.nodes.every(n => !n.layoutChanged));
  assert.deepEqual(explicit(control.edges), [[cuts, meeting]]);
});

it("rechecks saved positions once when a BOM hid a trailing wikilink", async () => {
  const notes = parse({ [budget]: "# Budget", [meeting]: "\uFEFFMeeting\r\n\r\nSee [[Budget]]" });
  const { layout } = ensureCaptureOrders(notes, emptyLayout());
  const positions = { [budget]: { x: 1, y: 2 }, [meeting]: { x: 30, y: 40 } };
  const links = createWikilinkIndex(notes);
  const old = new LatticeSemanticEngine(opts);
  await old.processNotes(notes, layout, undefined, { ...links, layoutKey: undefined });
  old.updateAutoPositions(positions, layout);
  const cache = old.exportCache();
  const fresh = new LatticeSemanticEngine(opts, cache);
  const graph = await fresh.restoreNotes(notes, layout, undefined, links);
  assert.ok(graph?.nodes.every(n => n.layoutChanged));
  assert.deepEqual(explicit(graph.edges), [[budget, meeting]]);
  assert.deepEqual(fresh.exportCache().entries, cache.entries);
  fresh.updateAutoPositions(positions, layout);
  const settled = new LatticeSemanticEngine(opts, fresh.exportCache());
  const reopened = await settled.restoreNotes(notes, layout, undefined, links);
  assert.ok(reopened?.nodes.every(n => !n.layoutChanged));
  assert.equal(createWikilinkIndex(parse({ [meeting]: "\uFEFFNo link" })).layoutKey, undefined);
});

it("invalidates deferred placement on a raw journal change even without a supplied resolver", async () => {
  const day = "2026-12-01", line = day + "@0";
  const first = parse({ [day]: "- Box 77" })[0];
  const incoming = "[[" + line + "#" + first.journalHash + "|Box 77]]";
  const notes = (row: string) => parse({ [day]: row, [meeting]: "See " + incoming });
  const previous = notes("- Box 77"), changed = notes("* Box 77");
  const { layout } = ensureCaptureOrders(previous, emptyLayout());
  const positions = { [line]: { x: 1, y: 2 }, [meeting]: { x: 30, y: 40 } };
  const engine = new LatticeSemanticEngine(opts);
  assert.deepEqual(explicit((await engine.processNotes(previous, layout)).edges), [[line, meeting]]);
  engine.updateAutoPositions(positions, layout);
  const cache = engine.exportCache();
  const warm = new LatticeSemanticEngine(opts, cache);
  assert.ok((await warm.restoreNotes(previous, layout))?.nodes.every(n => !n.layoutChanged));
  for (const graph of [await engine.processNotes(changed, layout), await warm.restoreNotes(changed, layout)]) {
    assert.ok(graph);
    assert.deepEqual(explicit(graph.edges), []);
    assert.ok(graph.nodes.every(n => n.layoutChanged));
  }
  warm.updateAutoPositions(positions, layout);
  const restored = new LatticeSemanticEngine(opts, warm.exportCache());
  assert.ok((await restored.restoreNotes(changed, layout))?.nodes.every(n => !n.layoutChanged));
});
