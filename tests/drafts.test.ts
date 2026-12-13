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
it("never recovers a new draft over the reserved ID of an unavailable numbered file", () => {
  const d = new DraftBackup("missing", id);
  d.store("Interrupted revision");
  const layout = { version: 1 as const, nextCaptureOrder: 2, notes: {
    [id]: { id, date: "2026-12-11", pinned:false, updatedAt:1, createdAt:1, captureOrder:1,
      legacyLineHash:"cbf29ce484222325", legacyOverride:true as const },
  }};
  const recovery = findDraft("missing",[],layout)!;
  assert.ok(recovery.changed);
  assert.notEqual(recovery.id,id);
  assert.equal(recovery.text,"Interrupted revision");
  recovery.backup.clear();
});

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
  assert.equal(map.size, 1);
  draft.clear();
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

it("recovers an archived original as a copy even on a matching base and hides exact duplicates without erasing them", () => {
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
  backup.clear();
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

it("counts only available drafts and rechecks the original before each review", () => {
  const key = 'lattice-draft:v1:"queue":';
  const original = parse({ [id]: "Saved" });
  for (const [updated, text] of ["older", "newest", " ", "Saved", "in use"].entries()) {
    map.set(key + updated, JSON.stringify({ id, text, updated, baseHash: null }));
  }
  const held = new Set([key + "4"]);
  const first = findDraft("queue", original, undefined, { occupied: held })!;
  assert.equal(first.remaining, 1);
  assert.equal(first.text, "newest");
  assert.equal(map.has(key + "3"), true);
  assert.equal(map.has(key + "4"), true);
  assert.ok(first.backup.clear());
  const next = findDraft("queue", original, undefined, { occupied: held })!;
  assert.equal(next.text, "older");
  assert.equal(next.remaining, 0);
  assert.ok(next.backup.clear());
  map.delete(key + "2");
  map.delete(key + "3");
  map.delete(key + "4");
});

it("does not delete a backup matching an older in-memory snapshot during a rescan", () => {
  const d = new DraftBackup("rescan", id, "New file version");
  d.store("Earlier version");
  const stale = parse({ [id]: "Earlier version" });
  assert.equal(findDraft("rescan", stale), undefined);
  const current = parse({ [id]: "New file version" });
  const restored = findDraft("rescan", current)!;
  assert.equal(restored.text, "Earlier version");
  assert.equal(restored.changed, false);
  restored.backup.clear();
});

it("never prunes or overwrites from a different Mac folder at the same path", () => {
  const original = { folder: "1:10" }, replacement = { folder: "1:20" };
  const notes = parse({ [id]: "Base" });
  const backup = new DraftBackup("Shared", id, "Base", original.folder);
  backup.store("Unsaved");
  const equal = findDraft("Shared", parse({ [id]: "Unsaved" }), undefined, replacement)!;
  assert.ok(equal.differentFolder);
  const copy = findDraft("Shared", notes, undefined, replacement)!;
  assert.ok(copy.differentFolder && copy.changed && copy.id !== id);
  copy.backup.store("Edited during review");
  const pending = findDraft("Shared", notes, undefined, original)!;
  assert.equal(pending.text, "Edited during review");
  assert.equal(pending.id, id);
  assert.equal(pending.changed, false);
  // Once a separate copy is saved, continued typing belongs to its folder.
  copy.backup.committed("Edited during review", "One more line");
  const resumed = findDraft("Shared", parse({ [copy.id]: "Edited during review" }), undefined, replacement)!;
  assert.equal(resumed.id, copy.id);
  assert.equal(resumed.changed, false);
  assert.equal(resumed.text, "One more line");
  assert.ok(resumed.backup.clear());
});

it("prefers drafts from the active folder over a newer mismatched capture", () => {
  const options = { folder: "1:10" };
  const first = new DraftBackup("Path", id, undefined, options.folder);
  first.store("Current directory");
  const later = new DraftBackup("Path", id, undefined, "2:111");
  later.store("Other directory");
  const selected = findDraft("Path", [], undefined, options)!;
  assert.equal(selected.text, "Current directory");
  assert.equal(selected.remaining, 1);
  assert.equal(selected.differentFolder, false);
  selected.backup.clear();
  const next = findDraft("Path", [], undefined, options)!;
  assert.ok(next.differentFolder && next.changed && next.id !== id);
  next.backup.clear();
  const legacy = new DraftBackup("Path", id);
  legacy.store("No recorded folder ID");
  const old = findDraft("Path", [], undefined, options)!;
  assert.equal(old.id, id);
  assert.equal(old.differentFolder, false);
  old.backup.clear();
});

it("finds a native folder by identity after it is explicitly selected or renamed", () => {
  const scope = { folder: "12:1983" };
  const original = parse({ [id]: "Base" });
  const alias = "/temporary/Sample";
  const d = new DraftBackup("", id, "Base", scope.folder);
  d.store("Started in the default folder");
  const lock = [...map].find(([key, raw]) => key.startsWith('lattice-draft:v1:"":') && raw.includes(scope.folder))![0];
  assert.equal(findDraft(alias, original, undefined, { folder: "12:1984" }), undefined);
  assert.equal(findDraft(alias, original), undefined);
  assert.equal(findDraft(alias, original, undefined, { ...scope, occupied: new Set([lock]) }), undefined);
  const candidate = findDraft(alias, original, undefined, scope)!;
  assert.equal(candidate.alternatePath, true);
  assert.equal(candidate.differentFolder, false);
  assert.equal(candidate.changed, false);
  assert.equal(candidate.id, id);
  assert.equal(candidate.text, "Started in the default folder");
  const direct = new DraftBackup(alias, id, "Base", scope.folder);
  direct.store("Here first");
  assert.equal(findDraft(alias, original, undefined, scope)?.text, "Here first");
  direct.clear();
  assert.equal(findDraft(alias, parse({ [id]: "New revision" }), undefined, scope)?.changed, true);
  assert.ok(candidate.backup.clear());
  assert.equal(map.has(lock), false);
});

it("cannot prune an Undo created or revised during a delayed Space read", () => {
  for (const existed of [false, true]) {
    const dir = "slow" + existed;
    const d = new DraftBackup(dir, id, "Saved later");
    if (existed) d.store("Interim draft");
    const stale = parse({ [id]: "Undone" });
    d.store("Undone");
    assert.equal(findDraft(dir, stale), undefined);
    const recovered = findDraft(dir, parse({ [id]: "Saved later" }))!;
    assert.equal(recovered.text, "Undone");
    assert.equal(recovered.changed, false);
    recovered.backup.clear();
  }
});

it("keeps an unchanged backup when an original is being replaced by a pending save", () => {
  const d = new DraftBackup("delayed", id, "Original");
  d.store("Original");
  const before = [...map];
  assert.equal(findDraft("delayed", parse({ [id]: "Original" })), undefined);
  assert.deepEqual([...map], before);
  const next = findDraft("delayed", parse({ [id]: "Replacement" }))!;
  assert.equal(next.text, "Original");
  assert.equal(next.changed, true);
  next.backup.clear();
});

it("reports damaged drafts only at this path without changing valid or invalid bytes", () => {
  const key = 'lattice-draft:v1:"bad":';
  const entries = ["", "{", '{"text":"one","text":"two"}', '{"text":1}', JSON.stringify({id, text:" ", updated:0, baseHash:null})];
  entries.forEach((raw, i) => map.set(key + i, raw));
  let count = 0;
  const options = { folder: "1:2", damaged() { count++; } };
  assert.equal(findDraft("unrelated", [], undefined, options), undefined);
  assert.equal(count, 0);
  assert.equal(findDraft("bad", [], undefined, options), undefined);
  assert.equal(count, 4);
  entries.forEach((raw, i) => {
    assert.equal(map.get(key + i), raw);
    map.delete(key + i);
  });
});

it("keeps a copy isolated through a stalled acknowledgement, edit and collision", () => {
  const dir = "copy";
  const target = "2026-12-13@cafe";
  const original = parse({ [id]: "Original" });
  const backup = new DraftBackup(dir, id, "Original");
  assert.ok(backup.store("Separate version"));
  assert.ok(backup.prepareCopy(target, "Separate version"));
  const reviewed = findDraft(dir, original)!;
  assert.ok(reviewed.copy);
  assert.equal(reviewed.id, target);
  assert.equal(findDraft(dir, parse({ [id]: "Edited elsewhere", [target]: "Separate version" })), undefined);
  assert.ok(reviewed.backup.store("Another version"));
  const collision = findDraft(dir, parse({ [id]: "Original", [target]: "Different file" }))!;
  assert.ok(collision.changed && collision.copy);
  assert.notEqual(collision.id, target);
  assert.notEqual(collision.id, id);
  collision.backup.clear();
});

it("keeps a failed copy to a replacement folder under explicit review", () => {
  const original = { folder: "1:10" }, replacement = { folder: "1:11" };
  const dir = "replacement";
  const backup = new DraftBackup(dir, id, "Prior", original.folder);
  assert.ok(backup.store("New draft"));
  const replaced = findDraft(dir, [], undefined, replacement)!;
  assert.ok(replaced.differentFolder);
  assert.ok(replaced.backup.prepareCopy(replaced.id, replaced.text));
  const again = findDraft(dir, [], undefined, replacement)!;
  assert.ok(again.differentFolder && again.copy);
  assert.equal(again.id, replaced.id);
  const moved = findDraft("/moved/replacement", [], undefined, replacement)!;
  assert.ok(moved.alternatePath && moved.differentFolder && moved.copy);
  assert.equal(moved.id, replaced.id);
  assert.equal(findDraft("/alias", [], undefined, {folder:"3:40"}), undefined);
  const atOriginal = findDraft(dir, parse({ [id]: "Prior" }), undefined, original)!;
  assert.ok(atOriginal.changed && atOriginal.differentFolder);
  assert.notEqual(atOriginal.id, id);
  assert.notEqual(atOriginal.id, replaced.id);
  const arrived = parse({ [replaced.id]: replaced.text });
  assert.equal(findDraft(dir, arrived, undefined, replacement), undefined);
  assert.equal(findDraft("/moved/replacement", arrived, undefined, replacement), undefined);
  assert.ok(findDraft(dir, arrived, undefined, original)?.differentFolder);
  again.backup.clear();
});

it("never approves an older equal-text draft whose copy destination was not recorded", t => {
  const backup = new DraftBackup("locked", id, "Original");
  assert.ok(backup.store("Text"));
  const original = [...map];
  const failed = t.mock.method(localStorage, "setItem", () => {});
  assert.equal(backup.prepareCopy("2026-12-13@def", "Text"), false);
  assert.equal(backup.retain("Text"), false);
  assert.deepEqual([...map], original);
  failed.mock.restore();
  assert.ok(backup.retain("Text"));
  assert.equal(findDraft("locked", [])!.id, "2026-12-13@def");
  backup.clear();
});

it("protects an equally worded scratchpad row when the raw line changes under a draft", () => {
  const dir = "renumbered-journal";
  const date = "2026-12-13", id = date + "@1";
  const original = parse({ [date]: "- Morning market\n  - Buy apples\n- School event\n  * Buy apples" });
  const moved = parse({ [date]: "- School event\n  * Buy apples" });
  const row = original[1];
  assert.equal(row.markdown, moved[1].markdown);
  assert.notEqual(row.journalHash, moved[1].journalHash);
  const draft = new DraftBackup(dir, id, row.markdown, undefined, { journalHash: row.journalHash });
  draft.store("Buy apples for market, 25 lb");
  const same = findDraft(dir, original)!;
  assert.equal(same.id, id);
  same.backup.store("Buy apples for market, 30 lb");
  const equalText = parse({ [date]: "- Another list\n  * Buy apples for market, 30 lb" });
  assert.ok(findDraft(dir, equalText)?.changed);
  const reviewed = findDraft(dir, moved)!;
  assert.ok(reviewed.changed);
  assert.notEqual(reviewed.id, id);
  assert.equal(reviewed.text, "Buy apples for market, 30 lb");
  reviewed.backup.store("Buy apples for market, 35 lb");
  const again = findDraft(dir, moved)!;
  assert.equal(again.id, reviewed.id);
  again.backup.clear();

  // Older backups didn't record the raw line. Its current layout might
  // already have been rebound, so the old editor's target is unverifiable.
  new DraftBackup(dir, id, row.markdown).store("Apples from an older editor");
  const unverified = findDraft(dir, moved)!;
  assert.ok(unverified.changed);
  assert.notEqual(unverified.id, id);
  unverified.backup.clear();
});
