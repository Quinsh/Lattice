import { it } from "node:test";
import assert from "node:assert/strict";
import { computeContextAttraction, createContextIndex } from "../src/engine/contextScorer.ts";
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
