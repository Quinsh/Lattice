import { it } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/storage.ts";
import { emptyLayout, ensureCaptureOrders } from "../src/layoutStore.ts";
import { createWikilinkIndex } from "../src/engine/wikilinks.ts";
import { interruptedTitle } from "../src/engine/lexicalSearch.ts";
import { excerptParts, prioritizeTitle, recentNotes, searchQuery, textMatches } from "../src/searchText.ts";

const notes = parse({
  "2026-12-02@a": "Ask about " + "the lab ".repeat(120) + "Q4-[88.3]S next Friday",
  "2026-12-03@a": "[Meeting](https://example.invalid/go/123)",
  "2026-12-01@a": "🧭 서울 여행 臺北",
});
it("locates literal identifiers and link destinations even beyond the card preview", () => {
  assert.equal(textMatches(notes, "Q4-[88.3]s")[0].note, notes[0]);
  const part = excerptParts(notes[0], "q4-[88.3]s");
  assert.equal(part.match, "Q4-[88.3]S");
  assert.equal(part.after, " next Friday");
  assert.ok(part.before.startsWith("…"));
  assert.equal(excerptParts(notes[1], "/go/123").match, "/go/123");
  assert.equal(excerptParts(notes[2], "서울".normalize("NFD")).match, "서울");
  assert.equal(excerptParts(notes[2], ".*").match, "");
  assert.equal(textMatches(notes, "   ").length, 0);
});
it("lists the latest captures without changing source order", () => {
  const { layout } = ensureCaptureOrders(notes, emptyLayout());
  assert.deepEqual(recentNotes(notes, layout), [notes[1], notes[0], notes[2]]);
});

it("moves only a unique visible title and leaves scores and duplicate titles alone", () => {
  const space = parse({
    "2026-12-02@1": "Read [[서울 여행]]",
    "2026-12-02@2": "# 서울 여행\n\nBook hotel",
    "2026-12-02@3": "Plan B",
    "2026-12-02@4": "**Plan B**\n\nMeeting",
  });
  const links = createWikilinkIndex(space);
  const hits = space.map((note, i) => ({ note, score: 0.9 - i / 10 }));
  assert.equal(links.title("Plan B"), undefined);
  for (const query of ["Plan", "plan b", "Book hotel", space[1].id, "서울"]) {
    assert.equal(prioritizeTitle(hits, links.title(query)), hits);
  }
  const picked = prioritizeTitle(hits, links.title("서울   여행".normalize("NFD")));
  assert.deepEqual(picked, [{note:space[1], direct:true}, hits[0], hits[2], hits[3]]);
  assert.equal(hits[0].note, space[0]);
  assert.equal(hits[1].score, 0.8);
  assert.deepEqual(prioritizeTitle([], space[1]), []);
});

it("recognizes a single interrupted first line without promoting a prefix over a word", () => {
  function lookup(query: string, ...texts: string[]) {
    const docs = parse(Object.fromEntries(texts.map((text, i) => ["2026-12-02@" + (i + 1), text])));
    return interruptedTitle(query, docs.map(note => ({ note })))?.markdown;
  }
  const sample = "## Héliotrope\n\nField notes";
  assert.equal(lookup("HÉLI".normalize("NFD"), "Garden", sample), sample);
  assert.equal(lookup("Ｈａｍ", "Hammock"), "Hammock");
  assert.equal(lookup("ham", "Hammock", "Have ham today"), undefined);
  assert.equal(lookup("ham", "Hammock", "[Menu](https://example.org/ham)"), undefined);
  assert.equal(lookup("ham", "Hammock", "Hamlet"), undefined);
  assert.equal(lookup("ham", "Hammock", "Hammock"), undefined);
  assert.equal(lookup("ham", "Ham"), undefined);
  assert.equal(lookup("ha", "Hammock"), undefined);
  assert.equal(lookup("ham bur", "Ham\n\nBurger"), undefined);
  assert.equal(lookup("明天去", "明天去台北"), undefined);
});

it("accepts straight and smart quotes for literal matches and bounds oversized pastes", () => {
  for (const value of ['  "Q4-[88.3]S" ', '“Q4-[88.3]S”']) {
    assert.deepEqual(searchQuery(value), { text: "Q4-[88.3]S", exact: true });
  }
  assert.deepEqual(searchQuery('  "Partial  '), { text: '"Partial', exact: false });
  assert.equal(searchQuery('🌿'.repeat(3000)).text.length, 2048);
});

it("counts visible aliases as competing titles and whole phrases while typing", () => {
  const [title, alias, mention] = parse({
    "2026-12-08@1": "# Juniper registry",
    "2026-12-08@2": "# [[2026-12-08@4|Juniper reserve]]",
    "2026-12-08@3": "Visit the [[2026-12-08@4|Juniper]] reserve by the river.",
  });
  assert.equal(interruptedTitle("Juniper re", [{note:title},{note:alias}]), undefined);
  assert.equal(interruptedTitle("Juniper re", [{note:alias}]), alias);
  assert.equal(interruptedTitle("Juniper reserve", [{note:{...title,text:"Juniper reserves",
    previewText:"Juniper reserves"}},{note:mention}]), undefined);
  assert.equal(interruptedTitle("2026-12", [{note:alias}]), undefined);
});
