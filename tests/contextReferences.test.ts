import { it } from "node:test";
import assert from "node:assert/strict";
import { computeContextAttraction, createContextIndex, isBareContactNote } from "../src/engine/contextScorer.ts";
import { rankByRelevance } from "../src/engine/lexicalSearch.ts";
import { parse } from "../src/storage.ts";

function context(first: string, second: string) {
  const notes = parse({"2026-12-13@a":first, "2026-12-13@b":second});
  return computeContextAttraction(notes[0],notes[1],notes);
}

it("does not infer shared names from sentence, paragraph and list beginnings", () => {
  for (const [first, second] of [
    ["Packing. Reserve two seats", "Travel advice? Reserve a towel"],
    ["# Orders\n\nLeave the spare receipt", "Quilt draft\nLeave a gap for the seam"],
    ["I like this. “Can we go?”", "What if we met earlier? Can you call?"],
    ["- Buy a towel\n- Repair lamp", "Laundry. Repair clothes"],
    ["1. Lower light\n2. Hang the art", "Gallery\n\nHang a green coat"],
    ["- [ ] Submit a paper\n- [ ] Place a bookmark", "Mail. Place two stamps"],
  ]) assert.equal(context(first,second).score,0,first);
});

it("does not conflate fragments of different full names with named references", () => {
  assert.equal(context("Visit Cedar Street","Cedar furniture and joinery").score,0);
  assert.equal(context("Talk to Jordan Park","Check with Jordan Lee").score,0);
  assert.equal(context("Leave for Orange Loop","Palette\nOrange on white").score,0);
});

it("preserves specific names, acronyms and addresses", () => {
  for (const [first,second] of [
    ["Mira called","Visit Mira"], ["Check with Jordan Park","Jordan Park replied"],
    ["Daniel","Debrief. Daniel chose to fly"], ["See Henry", "A call from Henry Kim"],
    ["Train to New York","New York in autumn"], ["Data from NASA","NASA meeting"],
    ["Read @sienna's proposal", "From @sienna"], ["See r@example.org","Invite r@example.org"],
  ]) assert.equal(context(first,second).evidence?.kind,"shared-reference",first);
});

it("updates reused facts for a paragraph break even when flattened content is identical", () => {
  const files = {"2026-12-13@a":"Sketch for Laurel", "2026-12-13@b":"Laurel is due tomorrow"};
  const first = parse(files);
  const before = createContextIndex(first);
  assert.equal(before.pair(0,1).evidence?.kind,"shared-reference");
  const next = parse({...files,"2026-12-13@a":"Sketch for\n\nLaurel"},first);
  assert.equal(first[0].text,next[0].text);
  const after = createContextIndex(next,before.facts);
  assert.equal(after.pair(0,1).score,0);
  assert.equal(after.facts[1],before.facts[1]);
  assert.deepEqual(after.pair(0,1),createContextIndex(next).pair(0,1));
});

it("keeps paragraph boundaries for inference even when a visible alias replaces the target", () => {
  const first = "# Errands\n\n[[Atlas|map]]\n\nReserve a seat";
  const second = "- [ ] Clean the house\n- [ ] Reserve a parking spot";
  assert.equal(context(first, second).score, 0);
  assert.equal(context(first, "Atlas").evidence?.kind, "wikilink");
  assert.equal(context(first, "A call from Atlas").score, 0);
  assert.equal(context(first, "A call from Map").score, 0);
});

it("keeps code searchable without inferring contacts, addresses, names or tags from examples", () => {
  for (const [markdown, query] of [
    ["`help@example.org`", "help@example.org"],
    ["Notes\n\n~~~ts\n#sponsor\n~~~", "#sponsor"],
    ["Notes\n\n    @admissions", "@admissions"],
    ["Notes\n\n<!-- @admissions -->", "@admissions"],
    ["Try `https://inventory.test/units`", "https://inventory.test/units"],
    ["Example `Alice King`", "Alice King"],
  ]) {
    const notes = parse({"2026-12-13@a": markdown, "2026-12-13@b": "Oranges"});
    assert.equal(context(markdown, query).score, 0, markdown);
    assert.equal(isBareContactNote(notes[0]), false, markdown);
    const result = rankByRelevance(query, notes, () => 0);
    assert.equal(result[0].note.id, notes[0].id);
    assert.ok(result[0].score >= .8);
  }
  const real = "Ask Lucy Chen about `@sample` #release";
  assert.equal(context(real, "Meet Lucy Chen").evidence?.kind, "shared-reference");
  assert.equal(context(real, "Ship #release").evidence?.kind, "tag");
});

it("revokes an inferred reference when the same text becomes code", () => {
  const files = {"2026-12-13@a": "library@example.org", "2026-12-13@b": "Ask library@example.org"};
  const first = parse(files);
  const before = createContextIndex(first);
  assert.equal(isBareContactNote(first[0]), true);
  assert.equal(before.pair(0,1).evidence?.kind, "shared-reference");
  const next = parse({...files, "2026-12-13@a": "`library@example.org`"}, first);
  assert.equal(first[0].text, next[0].text);
  assert.equal(first[0].previewText, next[0].previewText);
  const after = createContextIndex(next, before.facts);
  assert.equal(after.pair(0,1).score, 0);
  assert.equal(after.facts[1], before.facts[1]);
  assert.deepEqual(after.pair(0,1), createContextIndex(next).pair(0,1));
});

it("uses complete compound and accented names for matching and explanations", () => {
  for (const person of [
    "Jean-Pierre Castro", "Yun-Jin", "García Márquez", "D’Angelo", "Gareth O’Brien", "Park Min-Jae",
  ]) {
    const alternate = person.normalize("NFD").replaceAll("’", "'");
    const result = context("Rehearsal with " + person, "A call for " + alternate);
    assert.equal(result.evidence?.label, "Shared reference: " + person);
  }
  for (const [a,b] of [
    ["Mary-Jane Parks", "Jane Parks"], ["Yi-Feng Li", "Kai-Feng Li"],
    ["Alicia Méndez", "Alicia Ménard"], ["Elisa O’Brien", "John O’Brien"],
    ["Park Min-Jae", "Park Min-Ho"], ["Seung-Hee Kim", "Kyung-Hee Kim"],
  ]) assert.equal(context("Rehearsal with " + a, "A call for " + b).score, 0, a);
});

it("keeps the same bare contact evidence when an accepted link uses an ID", () => {
  const target = "2026-12-12@abc";
  const key = "2026-12-12@def";
  const contact = "[[" + target + "|Jane Doe]] jane@example.org";
  const action = "Email the proposal";
  const entries = parse({ "2026-12-12@aaa":action, [key]:contact, [target]:"Jane Doe" });
  assert.ok(isBareContactNote(entries[1]));
  assert.equal(createContextIndex(entries).pair(0,1).evidence?.kind, "recipient-context");
  assert.equal(createContextIndex(entries).pair(1,2).evidence?.kind, "wikilink");
  assert.deepEqual(context(action,contact),context(action,"[[Jane Doe]] jane@example.org"));
  assert.equal(context(contact,"Schedule a walk with Jane Doe").score,0);
  assert.equal(context(action,"[[" + target + "|Jane Doe]] `jane@example.org`").score,0);
  assert.equal(context(action,"[[" + target + "|Jane Doe]] old backup jane@example.org").score,0);
  assert.equal(context(action,"[[" + target + "|Jane Doe]] login jane@example.org").score,0);
});

it("treats a handwritten fullwidth document separator like its resolved ASCII ID", () => {
  const [action, contact, destination] = parse({
    "2026-10-30@aa": "Email the proposal",
    "2026-10-30@bb": "[[2026-10-30＠ABcd|Jane Doe]] jane@example.org",
    "2026-10-30@ABcd": "Jane Doe",
  });
  const index = createContextIndex([action, contact, destination]);
  assert.equal(contact.embeddingText, "Jane Doe jane@example.org");
  assert.equal(index.pair(0, 1).evidence?.kind, "recipient-context");
  assert.equal(index.pair(1, 2).evidence?.kind, "wikilink");
});
