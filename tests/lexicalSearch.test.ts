import assert from "node:assert/strict";
import { it } from "node:test";
import { interruptedTitle, missingIdentifier, rankByRelevance } from "../src/engine/lexicalSearch.ts";
import { LatticeSemanticEngine, type AtomicNote } from "../src/engine/semanticEngine.ts";

function doc(id: string, text: string, markdown?: string): AtomicNote {
  return { id, text, markdown, date: "2026-01-15", isTask: false, isCompleted: false };
}

it("retrieves full-document identifiers, URLs and query terms beyond the embedding cap", async () => {
  const engine = new LatticeSemanticEngine();
  const intro = "This is a long report about an unrelated topic. ".repeat(100);
  const notes = [
    doc("a", intro + "Word puzzle archive"),
    doc("b", intro + "Sketchbook product QH-9433. A foldable gray cover."),
    doc("c", "Reference", "[Reference](https://project.example/builds/r13)"),
  ];
  const graph = await engine.processNotes(notes);
  const before = structuredClone({ graph, notes, cache: engine.exportCache() });
  for (const query of ["QH-9433", "foldable sketchbook cover", "gray cover"]) {
    assert.equal((await engine.searchNotes(query, notes))[0].note.id, "b");
  }
  assert.equal((await engine.searchNotes("project.example/builds/r13", notes))[0].note.id, "c");
  assert.deepEqual({ graph, notes, cache: engine.exportCache() }, before);
});

it("prefers literal words and phrases to accidental cosine ties without matching inside longer words", () => {
  const notes = [doc("a", "Caterpillar"), doc("b", "New cat food"), doc("c", "Cat")];
  const scores = rankByRelevance("CAT", notes, (n) => n.id === "a" ? 1 : 0);
  assert.deepEqual(scores.map(({ note }) => note.id), ["c", "b", "a"]);
  assert.ok(scores.every((hit, i) => hit.score <= (scores[i - 1]?.score ?? 1)));
  const decision = [doc("a", "Enable caching"), doc("b", "Please do not enable caching")];
  assert.equal(rankByRelevance("do not enable caching", decision, () => 0.8)[0].note.id, "b");
});

it("finds Korean, Traditional Chinese, combining characters and emoji without relying on the model vocabulary", async () => {
  const engine = new LatticeSemanticEngine();
  const notes = [
    doc("a", "友善"), doc("b", "台中車站旁的咖啡店"), doc("c", "서울역에서 출발합니다"),
    doc("d", "Café supplies"), doc("e", "🌃 night photography"), doc("f", "예약하기"),
  ];
  await engine.processNotes(notes);
  for (const [query, id] of [["咖啡店", "b"], ["서울역", "c"], ["café", "d"], ["🌃", "e"], ["예약", "f"]]) {
    const matches = await engine.searchNotes(query, notes);
    assert.equal(matches[0].note.id, id);
  }
});

it("recomputes in-memory text features on edits even when model input is unchanged", async () => {
  const engine = new LatticeSemanticEngine();
  const intro = "General background. ".repeat(200);
  const notes = [doc("a", intro), doc("b", intro + "fiddle")];
  await engine.processNotes(notes);
  assert.equal((await engine.searchNotes("fiddle", notes))[0].note.id, "b");
  notes[0].text += "fiddle";
  notes[1].text = intro;
  await engine.processNotes(notes);
  assert.equal((await engine.searchNotes("fiddle", notes))[0].note.id, "a");
});

it("ranks an entire visible phrase across a wikilink alias and keeps its source ID searchable", () => {
  const label = "Our [[2026-12-08@3|Juniper]] reserve shelters otters.";
  const source = doc("a", label, label);
  source.previewText = "Our Juniper reserve shelters otters.";
  const other = doc("b", "Juniper reserves");
  const rank = (query: string) => rankByRelevance(query,[source, other], n => n === other ? .99 : 0);
  assert.equal(rank("Juniper reserve")[0].note.id,"a");
  assert.equal(rank("2026-12-08@3")[0].note.id,"a");
  source.previewText = "Our Juniper grove shelters otters.";
  assert.equal(rank("Juniper reserve")[0].note.id,"b");
});

it("never treats a neighboring identifier as an unfinished title or a complete code", () => {
  const key = "XS-418731";
  for (const title of ["XS-4187319 receipt", "XS-418731-b", "XS-418731_v2", "AB-XS-418731", "XS-418731.7"]) {
    const neighbor = doc("a", title);
    assert.equal(interruptedTitle(key, [{note:neighbor}]), undefined, title);
    assert.equal(missingIdentifier(key, neighbor), true, title);
    const actual = doc("b", "Use XS-418731. Verify the invoice.");
    assert.equal(rankByRelevance(key, [neighbor,actual], n => n === actual ? 0 : 1)[0].note.id, "b", title);
  }
  for (const text of ["XS-418731", "(XS-418731)", "See XS-418731-b vs XS-418731."]) {
    assert.equal(missingIdentifier(key, doc("a",text)),false,text);
  }
});

it("checks the numeric part of a mixed-script code while allowing ordinary CJK particles", () => {
  for (const [key, longer, valid] of [
    ["課題-12","課題-123 workshop","明天交課題-12的草稿"],
    ["수업-12","수업-123 workshop","수업-12를 신청하세요"],
    ["LAB-12","LAB-123","參加LAB-12的會議"],
  ]) {
    const wrong = doc("a",longer), actual = doc("b",valid);
    assert.equal(missingIdentifier(key,wrong),true,key);
    assert.equal(missingIdentifier(key,actual),false,key);
    assert.equal(rankByRelevance(key, [wrong,actual], n => n === actual ? 0 : 1)[0].note.id, "b",key);
  }
});
