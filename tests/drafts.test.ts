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
it("rebases live typing against each successful snapshot without losing a pending undo", () => {
  const backup = new DraftBackup("typing",id,"Initial");
  backup.store("One");
  backup.store("Two");
  assert.ok(backup.committed("One", "Two"));
  const active = findDraft("typing", parse({[id]:"One"}));
  assert.equal(active?.id, id);
  assert.equal(active?.text, "Two");
  assert.ok(backup.committed("Two", "Two", true));
  // If a queued save reaches disk immediately before a crash, the return
  // to the previous text must still be recoverable, as a separate copy.
  const interrupted = findDraft("typing", parse({[id]:"Three"}));
  assert.equal(interrupted?.text, "Two");
  assert.equal(interrupted?.changed,true);
  assert.ok(backup.committed("Three","Two"));
  assert.equal(findDraft("typing", parse({[id]:"Three"}))?.id,id);
  assert.ok(backup.committed("Two","Two"));
  assert.equal(findDraft("typing", parse({[id]:"Two"})),undefined);
});

it("recovers an archived original as a copy even on a matching base and drops exact duplicates", () => {
  const backup = new DraftBackup("archived",id,"Original");
  const original = parse({[id]:"Original"});
  const layout = {version:1 as const,nextCaptureOrder:2,notes:{[id]:{
    id,date:"2026-12-11",pinned:false,captureOrder:1,createdAt:1,updatedAt:2,archivedAt:2,
  }}};
  backup.store("Draft");
  const recovered = findDraft("archived",original,layout)!;
  assert.notEqual(recovered.id,id);
  assert.equal(recovered.changed,true);
  backup.store("Original");
  assert.equal(findDraft("archived",original,layout),undefined);
});

it("recovers older browser keys as new documents with a safe identifier", () => {
  const key = "2026-12-10@draft-xyz";
  const d = new DraftBackup("web",key,"Old");
  d.store("New");
  const recovered = findDraft("web",parse({[key]:"Old"}))!;
  assert.equal(recovered.changed,true);
  assert.match(recovered.id,/^\d{4}-\d\d-\d\d@[\da-f-]{36}$/);
  assert.equal(recovered.text,"New");
  recovered.backup.clear();
});
