import assert from "node:assert/strict";
import { it } from "node:test";
import {
  authoredText, editorText, enhancePreview, externalDestination,
} from "../src/editorMarkdown.ts";
import { firstTask, toggleTask } from "../src/markdownTasks.ts";
import type { Element, Root } from "hast";

it("round-trips original line endings, including an exact undo on mixed files", () => {
  for (const newline of ["\r", "\r\n", "\n"]) {
    const source = ["Header", "臺北", "🪴", ""].join(newline);
    assert.equal(editorText(source), "Header\n臺北\n🪴\n");
    assert.equal(authoredText(source, editorText(source) + "More\n"), source + "More" + newline);
  }
  const mixed = "First\r\nSecond\nThird\r";
  assert.equal(authoredText(mixed, editorText(mixed)), mixed);
});

it("changes one checkbox at its exact source offset without rewriting neighboring Markdown", () => {
  const source = "🧮\r\n\r\n1. [ ] Repeat\n   * [x] Repeat\r\n> - [X] Repeat\r\n\n```\n- [ ] Repeat\n```";
  const checked = toggleTask(source, source.indexOf("1."));
  assert.equal(checked, source.replace("1. [ ]", "1. [x]"));
  const unchecked = toggleTask(source, source.indexOf("*"));
  assert.equal(unchecked, source.replace("* [x]", "* [ ]"));
  assert.equal(toggleTask(source, source.indexOf("-")), source.replace("- [X]", "- [ ]"));
  for (const at of [-1, 0, 0.1, Number.NaN, source.length]) assert.equal(toggleTask(source, at), source);
  for (const unchanged of ["- [x]typo", "[-] sample", "- \n [ ] broken", "1. [a] Wrong"]) {
    assert.equal(toggleTask(unchanged, 0), unchanged);
  }
});

it("only shows a note-level task action for an actual first task", () => {
  assert.deepEqual(firstTask("\r\n  - [X] Already done"), {at:4, checked:true});
  assert.deepEqual(firstTask("+ [ ] To do"), {at:0, checked:false});
  for (const source of ["    - [ ] Indented code", "# Heading\n- [x] Task", "- [x]typo", "`- [ ] Example`"]) {
    assert.equal(firstTask(source), undefined);
  }
});

it("retains precise wiki targets after decoding entities and escaped brackets in prose", () => {
  const source = "前言 &amp; \\[[Escaped]] [[First|첫째]] [[Next]]";
  const paragraph: Element = { type: "element", tagName: "p", properties: {}, children: [{
    type: "text", value: "前言 & [[Escaped]] [[First|첫째]] [[Next]]",
    position: {start:{line:1, column:1, offset:0}, end:{line:1, column:source.length+1, offset:source.length}},
  }] };
  const tree: Root = { type:"root", children:[paragraph] };
  enhancePreview(source)(tree);
  const buttons = paragraph.children.filter(node => node.type === "element").filter(node => node.tagName === "button");
  assert.deepEqual(buttons.map(node => node.properties["data-target"]), ["First", "Next"]);
  assert.deepEqual(buttons[0].children, [{type:"text", value:"첫째"}]);
  assert.deepEqual(paragraph.children[0], {
    type:"element", tagName:"span", properties:{"data-source-caret":0},
    children:[{type:"text", value:"前言 & [[Escaped]] "}],
  });
});

it("confirms only absolute web addresses and single plain email addresses", () => {
  assert.equal(externalDestination("https://EXAMPLE.test"), "https://example.test/");
  assert.equal(externalDestination("http://example.test/test?x=1"), "http://example.test/test?x=1");
  assert.equal(externalDestination("mailto:foo+notes@example.edu"), "mailto:foo+notes@example.edu");
  for (const href of [
    undefined, "", "//remote.test/a", "local.md", "javascript:alert(1)", "data:image/png,test",
    "mailto:x@test.example?subject=spoof", "mailto:x@y.example%0A", "mailto:x@y.example,y@z.test",
    "https://a:b@test.example", "file:///tmp/note", "https://exa\nmple.test", "https://",
  ]) assert.equal(externalDestination(href), undefined, href);
});
