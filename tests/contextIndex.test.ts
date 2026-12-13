import assert from "node:assert/strict";
import { it } from "node:test";
import { createContextIndex, isBareContactNote } from "../src/engine/contextScorer.ts";
import { LatticeSemanticEngine, type AtomicNote } from "../src/engine/semanticEngine.ts";

function note(id: string, text: string): AtomicNote {
  return { id, text, date: "2026-01-15", isTask: false, isCompleted: false };
}

it("recognizes bounded phone and mail contacts without joining dates, lists or long fragments", () => {
  for (const text of ["212 555 1234", "+1 (212) 555-1234", "5551234", "team+test@sub.example.com"]) {
    assert.ok(isBareContactNote(note("phone", text)), text);
  }
  for (const text of ["2026-01-11", "1234\n5678", "1. ".repeat(10000), "x.".repeat(10000)]) {
    assert.ok(!isBareContactNote(note("other", text)), text.slice(0, 50));
  }
});

it("shares only resolved explicit links, even with zero automatic nomination slots", async () => {
  const engine = new LatticeSemanticEngine({ maxNominationsPerNote: 0 });
  const graph = await engine.processNotes([
    note("a", "Read [[Car]]"), note("b", "Car"), note("c", "Cargo ship"),
    note("d", "Cartography"), note("e", "Example: `[[Car]]`"),
  ]);
  assert.deepEqual(graph.edges.map((e) => [e.source, e.target, e.evidence?.kind]), [["a", "b", "wikilink"]]);
});

it("uses Space-wide tag counts, Unicode words, and avoids treating TODO as a person", () => {
  const notes = [
    note("a", "TODO: buy shoes #상점 #todo"),
    note("b", "TODO: 美食紀錄 #상점 #todo"),
    note("c", "TODO: English #todo"),
    note("d", "TODO: house"),
  ];
  const context = createContextIndex(notes);
  assert.equal(context.pair(0, 1).score, 0.225);
  assert.equal(context.pair(0, 1).evidence?.label, "Shared #상점");
  assert.equal(context.pair(0, 2).score, 0.15);
  assert.equal(context.pair(0, 3).score, 0);
});

it("guards unrelated CJK and account cards against near-identical unknown-token vectors", async () => {
  const engine = new LatticeSemanticEngine({ deferLayout: true });
  const notes = [note("a", "회의 일정"), note("b", "서울 기차표"), note("c", "서울역 출발"),
    note("d", "my recovery email is archive@example.test"), note("e", "friend@example.test")];
  await engine.processNotes(notes);
  const cache = engine.exportCache();
  for (const entry of Object.values(cache.entries)) entry.vector = [1, ...new Array(383).fill(0)];
  engine.loadCache(cache);
  const graph = await engine.processNotes(notes);
  const linked = (a: string, b: string) => graph.pinCandidates?.get(a)?.some((e) => e.id === b);
  assert.ok(!linked("a", "b"));
  assert.ok(linked("b", "c"));
  assert.ok(!linked("d", "e"));
});

it("compares Korean script cues as whole syllables across Unicode forms", async () => {
  const texts = ["생일 축하", "운동 일기"];
  const notes = texts.flatMap((text, i) => [note(i + "a", text), note(i + "b", text.normalize("NFD"))]);
  const index = createContextIndex(notes);
  for (let i = 0; i < notes.length; i++) for (let j = i+1; j < notes.length; j++) {
    assert.equal(index.allowsText(i,j), notes[i].text.normalize() === notes[j].text.normalize());
  }
  const graph = await new LatticeSemanticEngine({deferLayout:true}).processNotes(notes);
  assert.deepEqual(graph.edges.map(e=>[e.source,e.target]).sort(),[["0a","0b"],["1a","1b"]]);
});
