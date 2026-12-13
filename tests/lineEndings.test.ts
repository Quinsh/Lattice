import assert from "node:assert/strict";
import { it } from "node:test";
import { authoredText, editorText } from "../src/lineEndings.ts";
import { toggleTask } from "../src/markdownTasks.ts";

it("retains a uniform file's convention for edits, blank lines and new final breaks", () => {
  for (const end of ["\n", "\r", "\r\n"]) {
    const source = ["# Header", "body", ""].join(end);
    assert.equal(editorText(source), "# Header\nbody\n");
    assert.equal(authoredText(source, "Edited\n\nbody\n尾\n"), ["Edited", "", "body", "尾", ""].join(end));
    assert.equal(authoredText(source, "body"), "body");
    assert.equal(authoredText(source, ""), "");
  }
  assert.equal(authoredText("single", "single\nline"), "single\nline");
});

it("preserves every other byte through checkbox edits, typing and undo", () => {
  const source = "\uFEFF# 臺北 🪴  \r\n\r- [ ] Repeat\n- [ ] Repeat\r\n\tExample\r";
  const text = editorText(source);
  const checked = toggleTask(text, text.lastIndexOf("- [ ]"));
  const expected = toggleTask(source, source.lastIndexOf("- [ ]"));
  assert.equal(authoredText(source, checked), expected);
  assert.equal(authoredText(source, checked.replace("Example", "Edit")), expected.replace("Example", "Edit"));
  assert.equal(authoredText(source, toggleTask(checked, checked.indexOf("- [x]"))), source);
});

it("uses nearby endings for inserted lines and preserves the endings of surviving lines", () => {
  const source = "A\r\nB\nC\rD";
  assert.equal(authoredText(source, "new\nA\nB\nC\nD"), "new\r\n" + source);
  assert.equal(authoredText(source, "A\nB\nnew\nmore\nC\nD"), "A\r\nB\nnew\nmore\nC\rD");
  assert.equal(authoredText(source, "A\nB\nC\nD\ntail\n"), source + "\rtail\r");
  assert.equal(authoredText(source, "A\nC\nD"), "A\r\nC\rD");
  assert.equal(authoredText(source, "B\nC\n"), "B\nC\r");
});

it("keeps the last terminator of a split or joined line", () => {
  const source = "A\r\nhello world\nagain\rD";
  assert.equal(authoredText(source, "A\nhello\nworld\nagain\nD"), "A\r\nhello\nworld\nagain\rD");
  assert.equal(authoredText(source, "A\nhello world again\nD"), "A\r\nhello world again\rD");
});

it("follows unchanged lines between disjoint insertions, deletions and edits", () => {
  const source = "A\r\nB\nC\rD\r\nE\nF";
  assert.equal(authoredText(source, "A\nnew\nB\nC\nE\nF"), "A\r\nnew\r\nB\nC\rE\nF");
  assert.equal(authoredText(source, "A\nC\nE\nF"), "A\r\nC\rE\nF");
  assert.equal(authoredText(source, "a\nB\nnew\nC\nD\nE\nf"), "a\r\nB\nnew\nC\rD\r\nE\nf");
});

it("retains separate endings for repeated checklist lines around a new item", () => {
  const source = "Top\r\n- [ ] Repeat\nDivider\r- [ ] Repeat\r\nBottom\n";
  const edited = "Changed\n- [ ] Repeat\n- [ ] New\nDivider\n- [ ] Repeat\nEdited\n";
  const expected = "Changed\r\n- [ ] Repeat\n- [ ] New\nDivider\r- [ ] Repeat\r\nEdited\n";
  assert.equal(authoredText(source, edited), expected);
});

it("never merges two visible breaks when removing text between a CR and an LF", () => {
  const source = "header\rremove\nbody\r\n";
  const edited = "header\n\nbody\n";
  assert.equal(editorText(authoredText(source, edited)), edited);
  assert.equal(authoredText(source, editorText(source)), source);
});
