import { it } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/storage.ts";
import { excerptParts } from "../src/searchText.ts";

function excerpt(text: string, query: string) {
  const [note] = parse({ "2026-12-01@1": text });
  return excerptParts(note, query);
}

it("shows the whole short note even for a match at the end", () => {
  assert.deepEqual(excerpt("Bamboo seedlings need filtered water.", "water"), {
    before: "Bamboo seedlings need filtered ", match: "water", after: ".",
  });
});

it("starts long excerpts on words, keeping literal hits and Unicode intact", () => {
  const text = "Earlier paragraphs. ".repeat(24) + "Bamboo seedlings need filtered water.";
  const hit = excerpt(text, "water");
  assert.equal(hit.before, "…Bamboo seedlings need filtered ");
  assert.equal(hit.match, "water");
  assert.equal(hit.after, ".");
  for (const prefix of ["🌱".repeat(90), "🌱".repeat(90) + "中"]) {
    const { before, match, after } = excerpt(prefix + "水" + "🌱".repeat(100), "水");
    assert.ok(before.startsWith("…"));
    assert.equal(match, "水");
    assert.ok(after.endsWith("…"));
    assert.ok((before + match + after).length <= 138);
    assert.ok((before + match + after).isWellFormed());
  }
});
