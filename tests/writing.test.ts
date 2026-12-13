import { it } from "node:test";
import assert from "node:assert/strict";
import { emphasis, listReturn, type TextEdit } from "../src/writing.ts";

function apply(source: string, edit?: TextEdit) {
  assert.ok(edit);
  return source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
}

it("continues lists, nesting, numbered checklists and quoted items without inheriting completion", () => {
  for (const [left, added] of [
    ["* Friday", "* "], ["- [x] 等車", "- [ ] "], ["007) Morning", "008) "],
    ["3. [X] Hello", "4. [ ] "], ["> - Thought", "> - "],
    ["- 일기\n  + Evening", "  + "], ["# Title\n\n- Receipt ✨", "- "],
  ]) {
    assert.equal(apply(left, listReturn(left, left.length, left.length)), left + "\n" + added);
  }
  for (const left of ["- thing\n- ", "- thing\n- [ ] "]) {
    assert.equal(apply(left, listReturn(left, left.length, left.length)), "- thing\n\n");
  }
});

it("continues a list after a byte order mark and retains it on an empty first item", () => {
  for (const left of ["\uFEFF- [x] Read", "\uFEFF# 選択\n\n- [x] Read"]) {
    assert.equal(apply(left, listReturn(left, left.length, left.length)), left + "\n- [ ] ");
  }
  const empty = "\uFEFF- ";
  const edit = listReturn(empty, empty.length, empty.length);
  assert.equal(apply(empty, edit), "\uFEFF");
  assert.deepEqual(edit?.selection, [1, 1]);
});

it("leaves ordinary Enter, selection, code examples and long source to the native editor", () => {
  for (const left of ["line", "----", "\n", "999999999. End", "    - example",
    "```md\n- [ ] fenced", "~~~\n1. fenced", ">".repeat(300) + " - a", "x".repeat(150000) + "\n\n- end"]) {
    assert.equal(listReturn(left, left.length, left.length), undefined);
  }
  assert.equal(listReturn("- example", 3, 3), undefined);
  assert.equal(listReturn("- example", 3, 9), undefined);
});

it("toggles emphasis over a selection while preserving Unicode and surrounding spaces", () => {
  const text = "a  臺北 * 🌗  b";
  for (const marker of ["**", "_"] as const) {
    const edit = emphasis(text, 1, text.length - 1, marker);
    const marked = apply(text, edit);
    assert.equal(marked, "a  " + marker + "臺北 * 🌗" + marker + "  b");
    assert.equal(marked.slice(...edit.selection), "臺北 * 🌗");
    assert.equal(apply(marked, emphasis(marked, ...edit.selection, marker)), text);
    const empty = emphasis("", 0, 0, marker);
    assert.equal(apply("", empty), marker + marker);
    assert.deepEqual(empty.selection, [marker.length, marker.length]);
    const inserted = apply("", empty);
    assert.equal(apply(inserted, emphasis(inserted, ...empty.selection, marker)), "");
  }
});

it("uses reversible italics inside a word, next to particles and across combining marks", () => {
  for (const [before, word, after] of [
    ["我們","明天","要去臺北。"], ["다음 ","서울","에서"], ["東","京","へ"],
    ["💡", "서울", ""], ["", "서울", "👩‍🔬"], ["a", "bc", "d"], ["𝒜", "bc", "d"], ["바", "람", " "], ["e\u0301", "clair", ""],
  ]) {
    const value = before + word + after;
    const edit = emphasis(value, before.length, before.length + word.length,"_");
    const result = apply(value,edit);
    assert.equal(result,before + "*" + word + "*" + after);
    assert.equal(result.slice(...edit.selection),word);
    assert.equal(apply(result,emphasis(result,...edit.selection,"_")),value);
    assert.equal(apply(result,emphasis(result,edit.from,edit.from + word.length + 2,"_")),value);
  }
});

it("does not consume bold markers or the underscores in an identifier when toggling italics", () => {
  for (const [value, target] of [
    ["我們**明天**出發","我們***明天***出發"],
    ["Use **明天** today","Use ***明天*** today"],
    ["key_明天_label","key_*明天*_label"],
    ["*明天*","明天"],
  ]) {
    const at = value.indexOf("明天");
    const edit = emphasis(value,at,at+2,"_");
    assert.equal(apply(value,edit),target);
    if (target !== "明天") assert.equal(apply(target,emphasis(target,...edit.selection,"_")),value);
  }
});

it("never deletes a bold delimiter when the caret is between its characters", () => {
  for (const value of ["**bold**","__bold__","\uFEFF# **臺北**","文字***重點***"]) {
    for (const run of value.matchAll(/\*\*|__/g)) {
      const i = run.index! + 1;
      assert.equal(apply(value, emphasis(value,i,i,"_")),value);
    }
  }
});
