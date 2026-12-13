import assert from "node:assert/strict";
import { it } from "node:test";
import { fromMarkdown } from "mdast-util-from-markdown";
import { checklistState, footerTask, toggleTask } from "../src/markdownTasks.ts";

it("counts nested, quoted and ordered tasks without counting sample code", () => {
  const source = [
    "", "  + [X] 開始", "    - [x] 🪴", "", "1. [x] First", "2. [ ] Second",
    "", "> - [x] Quoted", "", "~~~md", "- [ ] Fenced", "~~~",
    "", "    - [ ] Indented", "", "`- [ ] Inline`", "", "-     [ ] More code",
    "- [ ]missing gap", "- [ ] ",
  ].join("\r\n");
  const state = { completed: false, checked: 4, firstChecked: true, total: 5, at: 4 };
  assert.deepEqual(checklistState(source), state);
  assert.deepEqual(checklistState(source, fromMarkdown(source)), state);
  const finished = toggleTask(source, source.indexOf("2."));
  assert.deepEqual(checklistState(finished), { ...state, checked: 5, completed: true });
  assert.deepEqual(checklistState(toggleTask(finished, source.indexOf("- [x]"))), state);
});

it("only classifies documents that start with an actual task", () => {
  assert.deepEqual(checklistState("- [x] Done"), { completed: true, checked: 1, firstChecked: true, total: 1, at: 0 });
  assert.deepEqual(checklistState("3) [ ] Next"), { completed: false, checked: 0, firstChecked: false, total: 1, at: 0 });
  for (const source of [
    "Plan\n\n- [ ] Later", "    - [x] Example", "-     [ ] Code", "- [ ] ", "- [ ]typo",
    "- [x] Done\n\n" + ">".repeat(5000) + "- [ ] Too deep",
  ]) assert.equal(checklistState(source), undefined);
});

it("only offers the first-item action when its scope is clear", () => {
  const one = "\r\n  - [ ] First";
  for (const writing of [true, false]) {
    assert.deepEqual(footerTask(one, writing), { at: 4, checked: false });
    assert.equal(footerTask(one + "\r\n    - [ ] Nested", writing), undefined);
    assert.equal(footerTask(one + "\r\n\r\n> 1. [x] Later", writing), undefined);
  }
  const sample = one + "\r\n\r\n~~~\r\n- [x] Code\r\n~~~";
  assert.deepEqual(footerTask(sample, false), { at: 4, checked: false });
});

it("counts GFM's own markers, even across lines, and skips table headers", () => {
  const first = "\uFEFF- [X] Book 🌿\r\n";
  const open = first + "-\r\n  [ ] Invite 서울\r\n\r\n> -\r\n>   [ ] Sign off\r\n";
  const table = first + "- [ ] Presenter | Room\r\n  -- | --\r\n  Ivy | 27";
  const flat = "- [x] Book\r\n- [ ] Invite\r\n";
  for (const [source, total, at] of [[open, 3, 1], [table, 1, 1], [flat, 2, 0]] as const) {
    const expected = { completed: total === 1, checked: 1, total, at, firstChecked: true };
    assert.deepEqual(checklistState(source), expected);
    assert.deepEqual(checklistState(source, fromMarkdown(source)), expected);
  }
  assert.equal(footerTask(open, false), undefined);
  assert.equal(footerTask(open, true), undefined);
  assert.deepEqual(footerTask(first, true), { at: 1, checked: true });
  assert.equal(toggleTask(first, 1), first.replace("[X]", "[ ]"));
});

it("never offers to change an example, placeholder, setext heading or table header", () => {
  for (const source of [
    "-     [ ] Example", "-   \t[ ] Example", "- [ ] ", "-\n [ ] Unindented",
    "- [ ] Header\n  ===", "- [ ] A | B\n  | --- | --- |\n  | C | D |",
  ]) {
    assert.equal(checklistState(source, fromMarkdown(source)), undefined, source);
    for (const writing of [true, false]) assert.equal(footerTask(source, writing), undefined, source);
  }
});
