import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { eraseSpaceNotes, load, loadSpace, parse, save } from "../src/storage.ts";
import { SpaceSession } from "../src/spaceSession.ts";
import {
  emptyLayout,
  ensureCaptureOrders,
  loadLayoutSnapshot,
  pinNote,
  pinNotesBatch,
  saveLayout,
  unpinNote,
} from "../src/layoutStore.ts";

const dir = "synthetic";
const date = "2026-12-11";
const id = date + "@abc";
const second = date + "@def";
const filesKey = "lattice-notes:" + dir;
const layoutKey = "lattice-layout:" + dir;
const values = new Map<string, string>();
const browserStorage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
  removeItem: (key: string) => values.delete(key),
};
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  values.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { ...browserStorage },
  });
});
afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

it("parallel captures keep both files and concurrent edits detect stale snapshots", async () => {
  await Promise.all([save(dir, id, "first", {}), save(dir, second, "other", {})]);
  const snapshot = { [id]: "first", [second]: "other" };
  assert.deepEqual(await loadSpace(dir), { files: snapshot, warnings: [] });
  const result = await Promise.allSettled([
    save(dir, id, "A", snapshot),
    save(dir, id, "B", snapshot),
  ]);
  assert.equal(result.filter((change) => change.status === "fulfilled").length, 1);
  assert.deepEqual(await load(dir), { ...snapshot, [id]: "A" });

  await assert.rejects(save(dir, id, "collision", {}), /changed/);
  values.delete(filesKey);
  await assert.rejects(save(dir, id, "resurrected", snapshot), /changed/);
  assert.equal(values.has(filesKey), false);
});

it("saves leave corrupted browser data untouched and surface quota failures", async () => {
  for (const raw of ["{", "[]", '{"bad":1}', "null"]) {
    values.set(filesKey, raw);
    await assert.rejects(loadSpace(dir));
    await assert.rejects(save(dir, id, "new", {}));
    assert.equal(values.get(filesKey), raw);
  }
  values.delete(filesKey);
  await save(dir, id, "original", {});
  localStorage.setItem = () => { throw new Error("Quota exceeded"); };
  await assert.rejects(save(dir, id, "replacement", await load(dir)), /Quota/);
  assert.equal((await load(dir))[id], "original");
});

it("legacy line revisions check the backing scratchpad and keep separate files authoritative", async () => {
  const line = date + "@1";
  const before = { [date]: "- first\n- second" };
  const after = { [date]: "- first\n- inserted\n- second" };
  values.set(filesKey, JSON.stringify(after));
  await assert.rejects(save(dir, line, "edited", before), /changed/);
  assert.deepEqual(await load(dir), after);
  await assert.rejects(save(dir, line, "unprotected", after), /Save as copy/);
  const session = new SpaceSession(dir);
  await session.open();
  await session.flush();
  // The journal hash by itself does not reserve this row for an override.
  await assert.rejects(save(dir, line, "unreserved", after), /Save as copy/);
  await session.write(line, "新筆記");
  const files = await load(dir);
  assert.deepEqual(files, { ...after, [line]: "新筆記" });
  const notes = parse(files);
  assert.deepEqual(notes.map((note) => note.text), ["first", "新筆記", "second"]);
  const updated = parse({ ...files, [line]: "- [x] 수정됨" }, notes);
  assert.equal(updated[0], notes[0]);
  assert.notEqual(updated[1], notes[1]);
  assert.equal(updated[1].isCompleted, true);
  assert.equal(updated[2], notes[2]);
});

it("requires the saved fingerprint for just the overridden row, including after layout replacement", async () => {
  const line = date + "@1";
  const files = { [date]: "- First\r\n  - [ ] 臺北 🍃\t\r\n", [id]: "Other" };
  values.set(filesKey, JSON.stringify(files));
  const session = new SpaceSession(dir);
  await session.open();
  await session.flush();
  const { layout } = await loadLayoutSnapshot(dir);
  assert.equal(layout.notes[line].legacyLineHash, "f73ca79c10c0b2ab");
  const changed = (fields: object) => JSON.stringify({
    ...layout, notes: { ...layout.notes, [line]: { ...layout.notes[line], ...fields } },
  });
  const good = JSON.stringify(layout);
  for (const invalid of [
    null, "{", JSON.stringify(emptyLayout()), JSON.stringify({ ...layout, version: 2 }),
    changed({ legacyLineHash: undefined }), changed({ legacyLineHash: "cbf29ce484222325" }),
    changed({ legacyOverride: false }), changed({ legacyOverride: "true" }),
    changed({ date: "2025-12-11" }), changed({ id: second }), changed({ pinned: true }),
    good.replace('"notes":', '"notes":{},"notes":'),
  ]) {
    if (invalid === null) values.delete(layoutKey);
    else values.set(layoutKey, invalid);
    await assert.rejects(session.write(line, "Override"), /Save as copy/);
    assert.deepEqual(await load(dir), files);
    assert.equal(localStorage.getItem(layoutKey), invalid);
  }
  // An unsupported layout can contain a plausible hash. The temporary v1
  // projection created for reading its notes must not authorize a first save.
  const future = JSON.stringify({ ...layout, version: 2 });
  values.set(layoutKey, future);
  const incompatible = new SpaceSession(dir);
  await incompatible.open();
  assert.equal(incompatible.snapshot().readOnlyLayout, true);
  await assert.rejects(incompatible.write(line, "Override"), /Save as copy/);
  assert.deepEqual(await load(dir), files);
  assert.equal(values.get(layoutKey), future);
  // Unrelated pin edits are allowed, even when the full layout no longer matches.
  const newer = JSON.stringify(pinNote(layout, id, date, 17, -12));
  values.set(layoutKey, newer);
  await session.write(line, "Override");
  assert.deepEqual(await load(dir), { ...files, [line]: "Override" });
  const marked = JSON.parse(newer);
  marked.notes[line].legacyOverride = true;
  assert.deepEqual(JSON.parse(values.get(layoutKey)!), marked);
  // Saving the reservation cannot allow stale manual edits into the newer layout.
  session.updateLayout(pinNote(session.snapshot().layout, id, date, 20, 25));
  await assert.rejects(session.flush(), /Unsaved layout/);
  assert.deepEqual(JSON.parse(values.get(layoutKey)!), marked);
});

it("keeps a journal line visible after its first layout write fails and a new row is inserted", async () => {
  const line = date + "@1";
  const files = { [date]: "- First\n- Original", [second]: "Existing" };
  values.set(filesKey, JSON.stringify(files));
  localStorage.setItem = (key, value) => {
    if (key === layoutKey) throw new Error("Read-only layout");
    browserStorage.setItem(key, value);
  };
  const session = new SpaceSession(dir);
  await session.open();
  await session.flush();
  assert.equal(session.snapshot().readOnlyLayout, true);
  await assert.rejects(session.write(line, "Edited separately"), /Save as copy/);
  await session.write(id, "Edited separately");
  await session.write(second, "Existing revision");
  assert.deepEqual(await load(dir), { ...files, [id]: "Edited separately", [second]: "Existing revision" });
  localStorage.setItem = browserStorage.setItem;
  await save(dir, date, "- First\n- Inserted\n- Original");
  const next = new SpaceSession(dir);
  await next.open();
  await next.flush();
  assert.equal(next.snapshot().notes.find(note => note.id === line)?.text, "Inserted");
  assert.equal(next.snapshot().legacyConflicts.length, 0);
});

it("does not create a recovered numbered document until its empty row reservation succeeds", async () => {
  const line = date + "@1";
  await assert.rejects(save(dir, line, "Missing snapshot"), /Save as copy/);
  const session = new SpaceSession(dir);
  await session.open();
  localStorage.setItem = () => { throw new Error("No layout space"); };
  await assert.rejects(session.write(line, "Recovered"), /Save as copy/);
  assert.equal(values.has(filesKey), false);
  assert.equal(values.has(layoutKey), false);
  const writes: string[] = [];
  localStorage.setItem = (key, value) => { writes.push(key); browserStorage.setItem(key, value); };
  const next = new SpaceSession(dir);
  await next.open();
  await next.write(line, "Recovered");
  await next.flush();
  assert.deepEqual(writes, [layoutKey, filesKey]);
  assert.equal((await loadLayoutSnapshot(dir)).layout.notes[line].legacyLineHash, "cbf29ce484222325");
  values.set(layoutKey, "{");
  const damaged = new SpaceSession(dir);
  await damaged.open();
  await damaged.write(line, "Existing revision");
  await damaged.write(id, "Independent");
  assert.deepEqual(await load(dir), { [line]: "Existing revision", [id]: "Independent" });
  assert.equal(values.get(layoutKey), "{");
});

it("recovers after one failed reservation without locking out later pin edits", async () => {
  const session = new SpaceSession(dir);
  await session.open();
  const a = date + "@0", b = date + "@1";
  localStorage.setItem = (key, value) => {
    localStorage.setItem = browserStorage.setItem;
    if (key === layoutKey) throw new Error("Temporary failure");
    browserStorage.setItem(key, value);
  };
  const first = session.write(a, "One");
  const second = session.write(b, "Two");
  await assert.rejects(first, /Save as copy/);
  await second;
  assert.deepEqual(await load(dir), { [b]: "Two" });
  assert.equal(session.snapshot().readOnlyLayout, false);
  await session.write(a, "One");
  session.updateLayout(pinNote(session.snapshot().layout, a, date, 4, 8));
  await session.flush();
  assert.equal((await loadLayoutSnapshot(dir)).layout.notes[a].x, 4);
});

it("damaged, partial, and future layouts are never silently replaced with an empty one", async () => {
  const good = pinNote(emptyLayout(), id, date, 10, 20);
  const invalid = (fields: object) =>
    JSON.stringify({ ...good, notes: { [id]: { ...good.notes[id], ...fields } } });
  for (const raw of [
    "", "{", "null", JSON.stringify({ ...good, version: 2 }),
    JSON.stringify({ ...good, notes: [] }), invalid({ id: second }),
    invalid({ x: null }), invalid({ pinned: "false" }), invalid({ captureOrder: -2 }),
  ]) {
    values.set(layoutKey, raw);
    await assert.rejects(loadLayoutSnapshot(dir), /layout/);
    await assert.rejects(saveLayout(dir, good, null), /changed/);
    assert.equal(values.get(layoutKey), raw);
  }
  await assert.rejects(saveLayout(dir, pinNote(good, id, date, NaN, 0)), /damaged/);
});

it("pin writes compare the exact loaded layout and preserve unrelated metadata", async () => {
  const good = pinNote(emptyLayout(), id, date, 9, -8);
  Object.assign(good.notes[id], { extra: "legacy", z: 1 });
  const raw = JSON.stringify({ ...good, workspace: "v1 extension" });
  values.set(layoutKey, raw);
  const snapshot = await loadLayoutSnapshot(dir);
  assert.equal(snapshot.raw, raw);
  const ordered = ensureCaptureOrders(parse({ [id]: "A", [second]: "B" }), snapshot.layout);
  const next = pinNotesBatch(ordered.layout, [{ id, date, x: 3, y: 4 }, { id: second, date, x: 7, y: -5 }]);
  const saved = await saveLayout(dir, unpinNote(next, id), raw);
  const parsed = JSON.parse(saved);
  assert.equal(parsed.workspace, "v1 extension");
  assert.equal(parsed.notes[id].extra, "legacy");
  assert.equal("z" in parsed.notes[id], false);
  assert.equal(parsed.notes[second].x, 7);
  assert.equal(snapshot.layout.notes[id].x, 9);
  await assert.rejects(saveLayout(dir, next, raw), /changed/);
  values.set(layoutKey, saved + "\n");
  await assert.rejects(saveLayout(dir, next, saved), /changed/);
  assert.equal(values.get(layoutKey), saved + "\n");
});

it("erase checks the layout and restores it if note removal fails", async () => {
  await save(dir, id, "safe", {});
  const files = await load(dir);
  const raw = await saveLayout(dir, pinNote(emptyLayout(), id, date, -5, 9), null);
  await assert.rejects(eraseSpaceNotes(dir, files, null), /changed/);
  assert.deepEqual(await load(dir), files);
  localStorage.removeItem = (key) => {
    if (key === filesKey) throw new Error("Storage offline");
    values.delete(key);
  };
  await assert.rejects(eraseSpaceNotes(dir, files, raw), /offline/);
  assert.deepEqual(await load(dir), files);
  assert.equal(values.get(layoutKey), raw);
  localStorage.removeItem = browserStorage.removeItem;
  await eraseSpaceNotes(dir, files, raw);
  assert.deepEqual(await load(dir), {});
  assert.equal(values.has(layoutKey), false);
});

it("uses the same task markers as the reader and separates list items in search text", () => {
  const [list, code, brokenMarker, literal, task] = parse({
    [id]: "# Ideas\n\n- Walk\n- Museum\n  - Library",
    [second]: "    - [ ] Code",
    [date + "@3"]: "-\n [ ] Not a list task",
    [date + "@4"]: "[x] Literal bracket",
    [date + "@5"]: "\r\n  + [X] 완료",
  });
  assert.equal(list.text, "Ideas Walk Museum Library");
  assert.equal(code.isTask, false);
  assert.equal(brokenMarker.isTask, false);
  assert.equal(literal.text, "[x] Literal bracket");
  assert.equal(task.isTask, true);
  assert.equal(task.isCompleted, true);
  assert.equal(task.text, "완료");
});

it("never vetoes close for automatic capture order alone, but protects manual pin failures", async () => {
  const { CloseGuard } = await import("../src/closeGuard.ts");
  const close = new CloseGuard();
  const attach = (session: InstanceType<typeof SpaceSession>) => close.attach({
    blocked: () => false, flushCache: async () => {}, flushWrites: () => session.flush(),
  });
  values.set(filesKey,JSON.stringify({[id]:"My note"}));
  const inconsistent = () => { throw new Error("No access"); };
  const write = localStorage.setItem;
  localStorage.setItem = inconsistent;
  const auto = new SpaceSession(dir);
  await auto.open();
  attach(auto);
  assert.equal(await close.allowClose(),true);
  assert.equal(auto.snapshot().readOnlyLayout,true);
  assert.equal(auto.snapshot().layoutError,"No access");
  localStorage.setItem = write;
  const manual = new SpaceSession(dir);
  await manual.open();
  await manual.flush();
  attach(manual);
  localStorage.setItem = inconsistent;
  manual.updateLayout(pinNote(manual.snapshot().layout,id,date,8,13));
  assert.equal(await close.allowClose(),false);
  assert.equal(manual.snapshot().readOnlyLayout,false);
  localStorage.setItem = write;
  manual.retryLayout();
  assert.equal(await close.allowClose(),true);
  assert.equal((await loadLayoutSnapshot(dir)).layout.notes[id].x,8);
});

it("does not normalize away duplicate browser document names or duplicate pin records on open", async () => {
  const { SpaceSession } = await import("../src/spaceSession.ts");
  const conflict = '{"'+id+'":"First","'+id+'":"Second"}';
  values.set(filesKey,conflict);
  await assert.rejects(save(dir,second,"Unrelated",{}),/duplicate/i);
  assert.equal(values.get(filesKey),conflict);
  values.set(filesKey,JSON.stringify({[id]:"First",[second]:"Second"}));
  const pin = pinNote(emptyLayout(),id,date,34,52).notes[id];
  const raw = '{"version":1,"nextCaptureOrder":2,"notes":{"'+id+'":'+JSON.stringify(pin)+
    ',"'+id+'":'+JSON.stringify({...pin,archivedAt:2})+'}}';
  values.set(layoutKey,raw);
  const s = new SpaceSession(dir);
  await s.open();
  await s.flush();
  assert.ok(s.snapshot().readOnlyLayout);
  assert.equal(s.snapshot().active.length,2);
  assert.equal(values.get(layoutKey),raw);
});

it("leaves unusable finite coordinates and exhausted ordering metadata untouched", async () => {
  const example = pinNote(emptyLayout(),id,date,2e6,-1e6);
  for (const bad of [
    pinNote(example,id,date,1e308,-1e308), pinNote(example,id,date,0,1e20),
    {...example,nextCaptureOrder:Number.MAX_SAFE_INTEGER},
  ]) {
    const raw = JSON.stringify(bad);
    values.set(layoutKey,raw);
    await assert.rejects(loadLayoutSnapshot(dir),/damaged/);
    assert.equal(values.get(layoutKey),raw);
  }
  values.set(layoutKey,JSON.stringify(example));
  assert.deepEqual((await loadLayoutSnapshot(dir)).layout,example);
});

it("uses all real checkboxes to classify a task-first note and keeps prose notes visible", () => {
  const [partial, complete, tabbed, prose] = parse({
    [id]:"- [x] Book train\n- [ ] Hotel",
    [second]:"1. [x] Book train\n2. [X] Hotel\n\n```\n- [ ] Example only\n```",
    [date+"@42"]:"- [\t] Leave now",
    [date+"@43"]:"# Itinerary\n- [x] Leave now",
  });
  assert.ok(partial.isTask && !partial.isCompleted);
  assert.ok(complete.isTask && complete.isCompleted);
  assert.ok(tabbed.isTask && !tabbed.isCompleted);
  assert.equal(tabbed.text,"Leave now");
  assert.ok(!prose.isTask && !prose.isCompleted);
});

it("rechecks the override reservation under the writer lock even when its hash still matches", async () => {
  const line = date + "@1";
  const files = { [date]: "- First\n- Original" };
  values.set(filesKey, JSON.stringify(files));
  const session = new SpaceSession(dir);
  await session.open();
  await session.flush();
  const old = values.get(layoutKey)!;
  let reserved = false;
  localStorage.setItem = (key, value) => {
    if (key === layoutKey) {
      reserved = JSON.parse(value).notes[line].legacyOverride === true;
      // Simulate an older layout arriving before the document actually commits.
      browserStorage.setItem(layoutKey, old);
    } else browserStorage.setItem(key, value);
  };
  await assert.rejects(session.write(line, "Revised"), /Save as copy/);
  assert.equal(reserved, true);
  assert.equal(values.get(layoutKey), old);
  assert.deepEqual(await load(dir), files);
});

it("stops writes, archive and erase after a browser Space disappears from its list", async () => {
  const root = "notebook", key = "lattice-spaces:" + root;
  const entries = JSON.stringify([["Personal",dir]]);
  values.set(key, entries);
  const session = new SpaceSession(dir, root);
  await session.open();
  values.delete(key);
  await assert.rejects(session.write(id, "No orphan"), /no longer listed/);
  assert.equal(values.has(filesKey), false);
  assert.equal(values.has(layoutKey), false);
  values.set(key, entries);
  await session.write(id, "Visible again");
  await session.flush();
  const raw = values.get(layoutKey);
  values.set(key, JSON.stringify([["Personal","different-folder"]]));
  await assert.rejects(session.erase(), /no longer listed/);
  assert.equal(session.archive(id, true), true);
  await assert.rejects(session.flush(), /Unsaved layout/);
  assert.equal(values.get(layoutKey), raw);
  assert.deepEqual(await load(dir), { [id]: "Visible again" });
  values.set(key, entries);
  session.retryLayout();
  await session.flush();
  assert.ok((await loadLayoutSnapshot(dir)).layout.notes[id].archivedAt);
});
