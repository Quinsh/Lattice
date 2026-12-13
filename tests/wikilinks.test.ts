import assert from "node:assert/strict";
import { it } from "node:test";
import { createWikilinkIndex, journalTarget, parseWikilinks } from "../src/engine/wikilinks.ts";
import { enhancePreview } from "../src/editorMarkdown.ts";
import { parse } from "../src/storage.ts";
import type { Element } from "hast";

it("recognizes handwritten journal references with fullwidth punctuation in the reader and resolver", () => {
  const [row] = parse({ "2026-12-01": "- Budget" });
  const ref = "2026-12-01＠0＃" + row.journalHash;
  assert.ok(journalTarget(ref));
  assert.equal(createWikilinkIndex([row]).resolve(ref), row);
  assert.equal(createWikilinkIndex(parse({ "2026-12-01": "- Dinner" })).resolve(ref), undefined);
  assert.equal(journalTarget("Section ＃3"), false);
});

it("keeps source offsets and ignores wikilinks in examples, links and escaped prose", () => {
  const markdown = [
    "🔍 [[約定 | afspraak ]] and [[Two]]",
    "An inline `[[Example]]` and \\[[Escaped]]",
    "[external [[Nested]]](https://example.test)",
    "~~~md", "[[No]]", "~~~", "",
    "    [[Code]]", "", "also [[Next]]",
  ].join("\n");
  const links = parseWikilinks(markdown);
  assert.deepEqual(links.map((link) => link.target), ["約定", "Two", "Next"]);
  assert.equal(links[0].alias, "afspraak");
  assert.equal(markdown.slice(links[0].start, links[0].end), "[[約定 | afspraak ]]");
});

it("prefers IDs and exact headings, resolves unique word prefixes and deduplicates backlinks", () => {
  const notes = parse({
    "2026-01-11@1": "# Cat\n\nCare plan",
    "2026-01-11@2": "Category theory",
    "2026-01-11@3": "Catch the bus",
    "2026-01-11@4": "Read [[CaT|animal]] and [[Cat]], then see [[2026-01-11@2]]",
    "2026-01-11@5": "A note with no links",
    "2026-01-11@6": "## 星期二\n\n下雨",
  });
  const index = createWikilinkIndex(notes);
  assert.equal(index.resolve("Cat"), notes[0]);
  assert.equal(index.resolve("CATEGORY"), notes[1]);
  assert.equal(index.resolve("Cate"), undefined);
  assert.equal(index.resolve("星期二"), notes[5]);
  assert.deepEqual(index.incoming(notes[0].id), [notes[3]]);
  assert.deepEqual(index.outgoing(notes[3].id), [notes[0], notes[1]]);
  assert.equal(index.reference(notes[3].id, notes[0].id), "CaT");
  assert.deepEqual(index.incoming(notes[2].id), []);
});

it("matches document IDs by exact case without changing title matching", () => {
  const upper = "2026-01-11@ABCD", lower = "2026-01-11@abcd", memo = "2026-01-11@20";
  const [grant, travel, source] = parse({
    [upper]: "# Grant applications", [lower]: "# Travel costs", [memo]: "See [[" + upper + "|Grant]]",
  });
  const links = createWikilinkIndex([grant, travel, source]);
  assert.equal(links.resolve(upper), grant);
  assert.equal(links.resolve(lower), travel);
  assert.equal(links.resolve("GRANT APPLICATIONS"), grant);
  assert.deepEqual(links.incoming(upper), [source]);
  assert.deepEqual(links.incoming(lower), []);
  assert.deepEqual(links.outgoing(memo), [grant]);
  assert.ok(links.layoutKey);
  const archived = createWikilinkIndex([travel, source], [grant]);
  assert.equal(archived.isArchived(upper), true);
  assert.equal(archived.isArchived(lower), false);
  assert.equal(archived.resolve(lower), travel);
  const missing = createWikilinkIndex([travel, source]);
  assert.equal(missing.resolve(upper), undefined);
  assert.deepEqual(missing.outgoing(memo), []);
  assert.equal(createWikilinkIndex([grant]).layoutKey, undefined);
});

it("never chooses arbitrarily between duplicate or ambiguous titles", () => {
  const notes = parse({
    "2026-01-12@1": "Book orders", "2026-01-12@2": "Book recommendations",
    "2026-01-12@3": "Café\n\nFirst visit", "2026-01-12@4": "Café\n\nSecond visit",
    "2026-01-12@5": "[[Book]], [[CAFÉ]]",
  });
  const index = createWikilinkIndex(notes);
  assert.equal(index.resolve("Book"), undefined);
  assert.equal(index.resolve("Café"), undefined);
  assert.deepEqual(index.outgoing(notes[4].id), []);
});

it("does not take down other backlinks when one deeply nested document exceeds Markdown limits", () => {
  const deep = ">".repeat(9000) + "[[Example]]";
  assert.doesNotThrow(() => parseWikilinks(deep));
  assert.equal(parseWikilinks("[[After]]")[0].target, "After");
});

it("presents aliases in card titles without changing source, indexed targets or literal examples", () => {
  const id = "2026-12-01@2";
  const source = [
    "# See [[" + id + "|研究組]]",
    "", "Keep \\[[same|example]] and `[[same|example]]`",
    "", "A &amp; B [[same|shown]] and [[普通]]",
  ].join("\r\n");
  const notes = parse({ "2026-12-01@1": source, [id]: "# Study group" });
  const [card, target] = notes;
  assert.equal(card.markdown, source);
  assert.ok(card.text.includes("[[" + id + "|研究組]]"));
  assert.equal(card.previewText?.replaceAll("\r", ""), "See 研究組\n\nKeep [[same|example]] and [[same|example]]\n\nA & B shown and [[普通]]");
  const links = createWikilinkIndex(notes);
  assert.deepEqual(links.outgoing(card.id), [target]);
  assert.equal(links.resolve("See 研究組"), card);
  assert.equal(links.reference(card.id, target.id), id);
});

it("retains raw link offsets and a final alias after a leading BOM", () => {
  const source = "\uFEFF# 登记 🌿\r\n\r\n\\[[Example]] and [[Project Plan|Plan]]";
  const [link] = parseWikilinks(source);
  assert.deepEqual(link, {
    target: "Project Plan", alias: "Plan", start: source.indexOf("[[Project"), end: source.length,
  });
  const [card, target] = parse({ "2026-12-01@1": source, "2026-12-01@2": "# Project Plan" });
  assert.equal(card.markdown, source);
  assert.equal(card.previewText, "登记 🌿\n\n[[Example]] and Plan");
  assert.deepEqual(createWikilinkIndex([card, target]).outgoing(card.id), [target]);
});

it("keeps literal examples out of links without disabling adjacent aliases", () => {
  const id = "2026-12-10@abc", link = "[[" + id + "|Map]]";
  for (const example of ["\\[\\[demo\\]\\]", "&#91;&#x5B;demo&#93;&#x5d;", "&lsqb;&lbrack;demo&rsqb;&rbrack;"]) {
    const source = "\uFEFF🌊 " + example + " and " + link + " &amp; " + example + " or " + link;
    const [card, target] = parse({ "2026-12-10@def": source, [id]: "# Map" });
    assert.equal(card.previewText, "🌊 [[demo]] and Map & [[demo]] or Map");
    assert.equal(card.embeddingText, card.previewText);
    assert.ok(card.text.includes(link));
    assert.deepEqual(createWikilinkIndex([card, target]).outgoing(card.id), [target]);
  }
});

it("maps only the authored link when escaped text decodes to the identical syntax", () => {
  const source = "See \\[\\[Plan|Trip\\]\\] and [[Plan|Trip]]";
  const paragraph: Element = { type: "element", tagName: "p", properties: {}, children: [{
    type: "text", value: "See [[Plan|Trip]] and [[Plan|Trip]]",
    position: { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: source.length + 1, offset: source.length } },
  }] };
  enhancePreview(source)({ type: "root", children: [paragraph] });
  const buttons = paragraph.children.filter(node => node.type === "element").filter(node => node.tagName === "button");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].properties["data-source-block"], source.lastIndexOf("Trip"));
  assert.equal(buttons[0], paragraph.children.at(-1));
});
