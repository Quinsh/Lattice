import assert from "node:assert/strict";
import { it } from "node:test";
import { parse } from "../src/storage.ts";
import { needsPlainText } from "../src/markdownSafety.ts";
import { createWikilinkIndex } from "../src/engine/wikilinks.ts";

it("keeps a Space available after a paste that exceeds Markdown recursion limits", () => {
  const good = "# Hello\n\nOriginal";
  for (const quote of [">".repeat(9000), "> ".repeat(4500), "- ".repeat(4096), "1. ".repeat(4096)]) {
    const bad = quote + "nest [[Hello]]";
    assert.equal(needsPlainText(bad), true);
    const notes = parse({ "2026-12-10@1": bad, "2026-12-10@2": good });
    assert.equal(notes.length, 2);
    assert.equal(notes[0].markdown, bad);
    assert.equal(notes[1].markdown, good);
    assert.deepEqual(createWikilinkIndex(notes).incoming(notes[1].id), []);
  }
});

it("allows ordinary nested quotes, code and multilingual lists", () => {
  assert.equal(needsPlainText("> > * 臺北\n> >   * 서울\n\n`a >> b`"), false);
});
