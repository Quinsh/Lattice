import assert from "node:assert/strict";
import { it } from "node:test";
import { createContextIndex } from "../src/engine/contextScorer.ts";
import { prepareModelInput } from "../src/engine/embedder.ts";
import { LatticeSemanticEngine } from "../src/engine/semanticEngine.ts";
import { createWikilinkIndex } from "../src/engine/wikilinks.ts";
import { parse } from "../src/storage.ts";

const source = "2026-12-12@0";
const first = "2026-12-12@c483f068-b237-44cb-b02d-6e1f008bd63d";
const second = "2026-12-12@844a7819-3336-4143-8b68-6db8befca6de";
const link = "[[" + first + "|Budget]]";

it("embeds only parsed document aliases, leaving manual titles and literal examples intact", () => {
  const examples = [link, "\\" + link, "`" + link + "`", "[[" + first + "]]", "[[Usual title|short]]", "[[2026-12-11@7|旧笔记]]"];
  const markdown = "\uFEFF# See " + examples.join(" and ");
  const [note] = parse({ [source]: markdown });
  assert.equal(prepareModelInput(note), "See Budget and " + link + " and " + link +
    " and [[" + first + "]] and [[Usual title|short]] and 旧笔记");
  assert.equal(note.markdown, markdown);
  assert.ok(note.text.includes(link));
  assert.ok(note.previewText?.includes("and short and 旧笔记"));
  assert.equal(prepareModelInput(parse({ [source]: "[[Topic|a]] and [[Budget]]" })[0]), "[[Topic|a]] and [[Budget]]");
});

it("keeps the original ID searchable and linked after a rename", async () => {
  const notes = parse({ [first]: "Updated plan", [second]: "Budget cuts", [source]: "- [ ] See " + link });
  const engine = new LatticeSemanticEngine({ deferLayout: true });
  const result = await engine.processNotes(notes);
  assert.equal(prepareModelInput(notes[2]), "See Budget");
  assert.equal((await engine.searchNotes(first, notes))[0].note.id, source);
  assert.equal((await engine.searchNotes("See Budget", notes))[0].note.id, source);
  assert.deepEqual(createWikilinkIndex(notes).outgoing(source), [notes[0]]);
  assert.equal(result.edges.filter(e => e.evidence?.kind === "wikilink").length, 1);
});

it("expires old ID-bearing inputs and reuses the vector for a retargeted identical alias", async () => {
  const files = { [first]: "One", [second]: "Two", [source]: link };
  const notes = parse(files);
  const engine = new LatticeSemanticEngine({ deferLayout: true });
  await engine.processNotes(notes.map(n => ({ ...n, embeddingText: undefined })));
  const before = engine.exportCache();
  before.entries[first].updatedAt = 17;
  engine.loadCache(before);
  assert.equal(engine.restoreNotes(notes), undefined);
  await engine.processNotes(notes);
  const current = engine.exportCache();
  assert.notEqual(before.entries[source].contentHash, current.entries[source].contentHash);
  assert.deepEqual(before.entries[first], current.entries[first]);
  current.entries[source].updatedAt = 42;
  engine.loadCache(current);
  assert.ok(await engine.restoreNotes(notes));
  const moved = parse({ ...files, [source]: link.replace(first, second) }, notes);
  assert.equal(engine.restoreNotes(moved), undefined);
  const { edges } = await engine.processNotes(moved);
  const changed = engine.exportCache().entries[source];
  assert.equal(changed.updatedAt, 42);
  assert.equal(changed.contentHash, current.entries[source].contentHash);
  assert.notEqual(changed.contextHash, current.entries[source].contextHash);
  const edge = edges.find(e => e.evidence?.kind === "wikilink")!;
  assert.deepEqual([edge.source, edge.target].sort(), [source, second].sort());
});

it("keeps short Chinese aliases under the script guard without inferring shared names", () => {
  const notes = parse({
    "2026-12-12@1": "[[" + first + "|高铁]]",
    "2026-12-12@2": "[[" + second + "|饺子]]",
    "2026-12-12@3": "[[" + first + "|Jordan Park]]",
    "2026-12-12@4": "Tell Jordan Park",
  });
  const context = createContextIndex(notes);
  assert.equal(context.allowsText(0, 1), false);
  assert.equal(context.pair(2, 3).score, 0);
});
