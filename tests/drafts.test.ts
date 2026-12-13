import { it } from "node:test";
import assert from "node:assert/strict";
import { DraftBackup, findDraft } from "../src/drafts.ts";
import { parse } from "../src/storage.ts";

const map = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { value: {
  get length() { return map.size; },
  key: (i: number) => [...map.keys()][i],
  getItem: (k: string) => map.get(k) ?? null,
  setItem(k: string, s: string) { map.set(k, s); },
  removeItem(k: string) { map.delete(k); },
}});
const id = "2026-12-11@42";
it("restores multiline text in its original Space and clears only the accepted draft", () => {
  const draft = new DraftBackup("", id);
  const value = "안녕하세요\n\n- [ ] 臺北 ✨";
  assert.ok(draft.store(value));
  assert.equal(findDraft("Other", []), undefined);
  const recovery = findDraft("", [])!;
  assert.equal(recovery.text, value);
  assert.equal(recovery.id, id);
  assert.equal(recovery.changed, false);
  recovery.backup.clear();
  assert.equal(findDraft("", []), undefined);
});
it("changed or missing originals recover as copies and never resurrect the old ID", () => {
  const original = parse({[id]:"first"});
  const draft = new DraftBackup("test", id, "first");
  draft.store("edit");
  assert.equal(findDraft("test", original)?.id, id);
  for (const notes of [[], parse({[id]:"external"})]) {
    const recovery = findDraft("test", notes)!;
    assert.notEqual(recovery.id, id);
    assert.equal(recovery.changed, true);
    assert.equal(recovery.text, "edit");
  }
  assert.equal(findDraft("test", parse({[id]:"edit"})), undefined);
  assert.equal(map.size, 0);
});
it("one editor cannot clear a newer draft held by a second window", () => {
  const a = new DraftBackup("two", id);
  a.store("shared");
  const b = findDraft("two", [])!.backup;
  a.store("newer");
  b.clear();
  assert.equal(findDraft("two", [])!.text, "newer");
  b.store("separate");
  assert.equal(map.size, 2);
  a.clear();
  b.clear();
});
