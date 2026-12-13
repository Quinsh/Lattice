import { it } from "node:test";
import assert from "node:assert/strict";
import { createWikilinkIndex, parseWikilinks } from "../src/engine/wikilinks.ts";
import { openLinkRange, matchingTitles, completeLink, linkProbe } from "../src/linkCompletion.ts";
import { ensureCaptureOrders, emptyLayout } from "../src/layoutStore.ts";
import { parse } from "../src/storage.ts";

const notes = parse({
  "2026-11-12@1": "# A walk in 臺北\n\nFilm",
  "2026-11-12@2": "# 臺北\n\nHiking",
  "2026-11-12@3": "# 서울\n\nCoffee",
  "2026-11-12@4": "# 서울\n\nDance",
  "2026-11-12@5": "Archive",
});
const {layout} = ensureCaptureOrders(notes, emptyLayout());
layout.notes[notes[4].id].archivedAt = 10;
const links = createWikilinkIndex(notes.slice(0,4));

it("reuses only the same link context while a query changes", () => {
  const check = linkProbe();
  const probe = (text: string, caret = text.length) => openLinkRange(text, caret, caret, check);
  assert.equal(probe("See [[")?.query, "");
  assert.equal(probe("See [[서울")?.query, "서울");
  assert.equal(probe("    [[서울"), undefined);
  assert.equal(probe("See [[서울")?.from, 4);
  const content = "`[[Target]]` and [[Target]]";
  assert.equal(probe(content, 9), undefined);
  assert.equal(probe(content, content.length - 2)?.query, "Target");
  assert.equal(probe(content, 9), undefined);
  assert.equal(probe("`[[Title`", 8), undefined);
  assert.equal(probe("`[[Title ", 8)?.query, "Title");
});

it("completes only an unescaped, open link in ordinary prose", () => {
  const probe = (text: string) => openLinkRange(text, text.length, text.length);
  assert.deepEqual(probe("A [[서울"), { from:2, to:6, caret:6, query:"서울" });
  assert.deepEqual(openLinkRange("[[x]]", 3, 3), { from:0, to:5, caret:3, query:"x" });
  assert.equal(openLinkRange("[[서울]]", 3,3), undefined);
  assert.equal(openLinkRange("[[서울", 2, 3), undefined);
  assert.equal(openLinkRange("`[[title`", 8, 8), undefined);
  for (const text of ["\\[[note", "[[Title|alias", "[[closed]]", "    [[code", "```\n[[code", "[[line\nbreak"]) {
    assert.equal(probe(text), undefined, text);
  }
});

it("prioritizes exact and recent titles and excludes self and archive", () => {
  assert.deepEqual(matchingTitles(notes, layout, "", "臺北").map(n => n.id), [notes[1].id,notes[0].id]);
  assert.deepEqual(matchingTitles(notes, layout, notes[0].id, "").map(n => n.id),
    [notes[3].id,notes[2].id,notes[1].id]);
});

it("anchors all selected notes by ID with a readable alias, including unique titles", () => {
  const range = openLinkRange("Go [[",5,5)!;
  for (const choice of matchingTitles(notes, layout, "", "")) {
    const change = completeLink(range, choice);
    const [parsed] = parseWikilinks(change.insert);
    assert.equal(links.resolve(parsed.target)?.id, choice.id);
    assert.equal(parsed.target, choice.id);
    assert.equal(parsed.alias, choice.title);
  }
});

it("keeps meaningful punctuation in link labels, readable prose and embeddings", () => {
  const id = "2026-12-01@abc", source = "2026-12-01@def";
  for (const title of ["x < 2", "x > 2", "P(A|B)", "O(n * m)", "state_dict", "R&D · Cafe\u0301", "x ~ N(0,1)", "C:\\data"]) {
    const original = parse({ [id]: "# " + title });
    const [choice] = matchingTitles(original, emptyLayout(), "", "");
    const { insert } = completeLink(openLinkRange("[[", 2, 2)!, choice);
    assert.equal(insert, "[[" + id + "|" + title + "]]");
    const [note] = parse({ [source]: "See " + insert });
    assert.equal(note.previewText, "See " + title);
    assert.equal(note.embeddingText, "See " + title);
    assert.equal(note.contextText, "See [[" + title + "]]");
    assert.equal(createWikilinkIndex([...original, note]).outgoing(source)[0]?.id, id);
  }
});

it("keeps literal delimiters recognizable without letting them break a link or table cell", () => {
  const id = "2026-12-01@abc";
  const titles = ["Plan [Q1]", "P(A|B)", "MyClass.__init__", "List<T>", "*args*", "~~old~~", "`inline`", "&#91;", "&NewLine;"];
  for (const title of titles) {
    const [choice] = matchingTitles(parse({ [id]: "# `` " + title + " ``" }), emptyLayout(), "", "");
    const { insert } = completeLink(openLinkRange("| [[", 4, 4)!, choice);
    const [link] = parseWikilinks(insert);
    assert.equal(link?.target, id);
    assert.equal(link.alias?.normalize("NFKC"), title);
    assert.equal(insert.split("|").length, 2);
    const [doc] = parse({ "2026-12-01@def": insert });
    assert.equal(doc.embeddingText, link.alias);
    assert.equal(doc.previewText, link.alias);
  }
});

it("keeps aliases and backlinks intact when more arithmetic is typed later", () => {
  const id = "2026-12-01@abc", source = "2026-12-01@def";
  for (const [title, later] of [["2*x", " and 4*y"], ["U~N(0,1)", " and V~N(0,1)"]]) {
    const original = parse({ [id]: "# " + title });
    const [choice] = matchingTitles(original, emptyLayout(), "", "");
    const { insert } = completeLink(openLinkRange("[[", 2, 2)!, choice);
    const [note] = parse({ [source]: insert + later });
    assert.equal(note.previewText?.normalize("NFKC"), title + later);
    assert.equal(createWikilinkIndex([...original, note]).incoming(id)[0]?.id, source);
  }
});

it("avoids emphasis and HTML across two labels, including a handwritten first label", () => {
  const id = "2026-12-01@abc", prior = "2026-12-01@def";
  const pairs = [
    ["2*x", "4*y", "4＊y", false], ["*args", "x*", "x＊", false],
    ["<!--", "-->", "--＞", false, "-->"], ["-->", "<!--", "＜!--", true, "<!--"],
  ] as const;
  for (const [first, second, safe, prepend, separate = safe] of pairs) {
    const [choice] = matchingTitles(parse({ [id]: "# `" + second + "`" }), emptyLayout(), "", "");
    const other = "[[" + prior + "|" + first + "]]";
    const sameLine = prepend ? ["", " and " + other, safe] : [other + " and ", "", safe];
    for (const [before, after, label] of [sameLine, [other + "\n\n", "", separate]]) {
      const source = before + "[[" + after, at = before.length + 2;
      const { from, to, insert } = completeLink(openLinkRange(source, at, at)!, choice, source);
      const links = parseWikilinks(source.slice(0, from) + insert + source.slice(to));
      assert.equal(links.find(link => link.target === prior)?.alias, first);
      assert.equal(links.find(link => link.target === id)?.alias, label);
    }
  }
});

it("matches GFM heading text without stripping tildes from code or probability formulas", () => {
  const targets = parse({
    "2026-12-01@abc": "# Use ~~old~~ text\n\nRead this.",
    "2026-12-01@def": "# Use `~~old~~` literally",
    "2026-12-01@fed": "# x ~ N(0,1)",
  });
  const [styled] = matchingTitles(targets, emptyLayout(), "", "Use old text");
  const [literal] = matchingTitles(targets, emptyLayout(), "", "literally");
  const [math] = matchingTitles(targets, emptyLayout(), "", "x ~");
  assert.equal(styled.title, "Use old text");
  assert.equal(styled.detail, "Read this.");
  assert.equal(literal.title, "Use ~~old~~ literally");
  const value = "~~Previous~~ and [[x";
  const edit = completeLink(openLinkRange(value, value.length, value.length)!, math, value);
  assert.equal(edit.insert, "[[" + math.id + "|x ~ N(0,1)]]");
});

it("reserves absent IDs and keeps new links on the chosen destination after a rename", () => {
  const original = parse({ "2026-12-01@abc":"# Budget" });
  const [choice] = matchingTitles(original, emptyLayout(), "", "Bud");
  const link = completeLink(openLinkRange("[[Bud",5,5)!,choice).insert;
  const next = parse({
    "2026-12-01@abc":"# Grant budget",
    "2026-12-01@def":"# Budget cuts",
    "2026-12-01@fed":"# Agenda\n\nSee " + link,
  });
  const index = createWikilinkIndex(next);
  assert.deepEqual(index.outgoing("2026-12-01@fed").map(n => n.id), [choice.id]);
  const collision = parse({"2026-12-01@bbb":"# " + choice.id});
  assert.equal(createWikilinkIndex(collision).resolve(choice.id), undefined);
});

it("recognizes a first header cell without a leading pipe while keeping existing aliases untouched", () => {
  const header = "[[臺 | Owner\n:--- | ---:\n1 | Anna";
  const range = openLinkRange(header, 3, 3)!;
  assert.equal(range.cell, true);
  const [choice] = matchingTitles(notes, layout, "", "臺北");
  const change = completeLink(range, choice);
  assert.equal(change.insert, "[[" + choice.id + "\\|臺北]]");
  assert.equal(header.slice(change.to), " | Owner\n:--- | ---:\n1 | Anna");
  assert.equal(openLinkRange("[[臺|Alias]] | Owner\n---|---", 3, 3), undefined);
  assert.equal(openLinkRange("[[臺 | unfinished alias\nNext sentence", 3, 3), undefined);
});

it("protects table cells without escaping each following link in ordinary text", () => {
  const [choice] = matchingTitles(notes, layout, "", "臺北");
  for (const before of ["| [[臺", "Document | Author\n---|---\n[[臺", "| Doc | Person |\r\n|---|---|\r\n| a | b |\r\n[[臺"]) {
    const range = openLinkRange(before, before.length, before.length)!;
    const {insert} = completeLink(range,choice);
    assert.ok(insert.includes("\\|"));
    const [link] = parseWikilinks(insert);
    assert.equal(link.target, choice.id);
    assert.equal(link.alias, choice.title);
  }
  const prose = "See [[2026-11-12@1|First]] and [[臺";
  const range = openLinkRange(prose, prose.length, prose.length)!;
  assert.ok(!completeLink(range,choice).insert.includes("\\|"));
  const closed = "| [[Title|existing alias]] |";
  assert.equal(openLinkRange(closed,9,9), undefined);
});

it("binds a selected journal line to its original text without changing unqualified handwritten IDs", () => {
  const date = "2026-12-10", id = date + "@0", source = date + "@ace";
  const journal = "- Budget\r\nTrip";
  const original = parse({[date]:journal});
  const [choice] = matchingTitles(original, emptyLayout(), "", "Bud");
  const text = "See " + completeLink(openLinkRange("[[Bud",5,5)!,choice).insert;
  const [link] = parseWikilinks(text);
  const moved = parse({[date]:"Different\n" + journal, [source]:text}, original);
  const changed = createWikilinkIndex(moved);
  assert.equal(changed.resolve(link.target), undefined);
  assert.equal(changed.resolve(id)?.markdown,"Different");
  assert.equal(changed.resolve("Budget")?.id,date + "@1");
  assert.equal(changed.incoming(id).length,0);
  assert.equal(changed.outgoing(source).length,0);
  const restored = parse({[date]:journal.replace("\r",""), [source]:text}, moved);
  const active = createWikilinkIndex(restored);
  assert.equal(active.resolve(link.target)?.id,id);
  assert.equal(active.incoming(id)[0]?.id,source);
  assert.equal(active.outgoing(source)[0]?.id,id);
  assert.notDeepEqual(active.layoutKey, changed.layoutKey);
  const archive = createWikilinkIndex(restored.slice(1), [restored[0]]);
  assert.ok(archive.isArchived(link.target));
  assert.equal(archive.resolve(link.target),undefined);
  assert.equal(restored.find(n => n.id === source)?.embeddingText, "See Budget");
  assert.match(link.target,/^2026-12-10@0#[a-f0-9]{16}$/);
  const impersonator = parse({[date+"@bbb"]:link.target});
  assert.equal(createWikilinkIndex(impersonator).resolve(link.target),undefined);
});
