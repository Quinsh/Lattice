import { it } from "node:test";
import assert from "node:assert/strict";
import { SpaceSession } from "../src/spaceSession.ts";
import { load, save } from "../src/storage.ts";
import { loadLayout, loadLayoutSnapshot, pinNote, saveLayout } from "../src/layoutStore.ts";

const id = "2026-12-10@abc", date = id.slice(0, 10);
it("flush includes nested writes and preserves pins during concurrent capture", async () => {
  const session = new SpaceSession("concurrent");
  await session.open();
  await session.write(id, "One");
  const a = session.snapshot().notes[0];
  const writing = session.write("2026-12-11@abc", "Two");
  session.updateLayout(pinNote(session.snapshot().layout, id, date, 7, 8));
  session.updateLayout(pinNote(session.snapshot().layout, id, date, 9, 10));
  await session.flush();
  await writing;
  const layout = await loadLayout(session.dir);
  assert.equal(layout.notes[id].x, 9);
  assert.equal(layout.notes["2026-12-11@abc"].captureOrder, 2);
  assert.equal(session.snapshot().notes[0], a);
});

it("a stale editor cannot overwrite another writer, but can save a copy", async () => {
  const session = new SpaceSession("conflict");
  await session.open();
  await session.write(id, "Initial");
  await save(session.dir, id, "Changed elsewhere");
  await assert.rejects(session.write(id, "Local edit"));
  await session.write("2026-12-10@def", "Local edit");
  await session.flush();
  assert.deepEqual(await load(session.dir), { [id]: "Changed elsewhere", "2026-12-10@def": "Local edit" });
});

it("external pin changes block stale layout writes and erase without blocking Markdown", async () => {
  const session = new SpaceSession("pin-conflict");
  await session.open();
  await session.write(id, "Initial");
  await session.flush();
  const { layout, raw } = await loadLayoutSnapshot(session.dir);
  await saveLayout(session.dir, pinNote(layout, id, date, 10, 10), raw);
  session.updateLayout(pinNote(layout, id, date, 50, 50));
  await assert.rejects(session.flush());
  await session.write(id, "Revised");
  await assert.rejects(session.erase());
  assert.equal((await loadLayout(session.dir)).notes[id].x, 10);
  assert.equal((await load(session.dir))[id], "Revised");
});

it("cancels a discarded Space load before it can create capture metadata", async () => {
  const session = new SpaceSession("aborted");
  await save(session.dir, id, "Existing");
  const controller = new AbortController();
  const opening = session.open(controller.signal);
  controller.abort();
  await opening;
  assert.equal(session.snapshot().ready, false);
  assert.equal((await loadLayoutSnapshot(session.dir)).raw, null);
});

it("archiving a legacy line preserves its source, pin and order even across reopen", async () => {
  const session = new SpaceSession("archive");
  await save(session.dir, date, "- One\n- Two\n");
  await session.open();
  const first = date + "@0";
  session.updateLayout(pinNote(session.snapshot().layout, first, date, -50, 18));
  const before = session.snapshot().layout.notes[first];
  session.archive(first, true);
  await session.flush();
  assert.deepEqual(await load(session.dir), { [date]: "- One\n- Two\n" });
  const restored = new SpaceSession(session.dir);
  await restored.open();
  assert.equal(restored.snapshot().active.length, 1);
  assert.equal(restored.snapshot().archived[0].id, first);
  restored.archive(first, false);
  await restored.flush();
  const record = (await loadLayout(session.dir)).notes[first];
  assert.deepEqual(record, { ...before, updatedAt: record.updatedAt });
  assert.equal(restored.snapshot().active.length, 2);
  assert.equal(restored.snapshot().archived.length, 0);
});

it("refuses a direct write over an archived document while allowing a separate copy", async () => {
  const session = new SpaceSession("protected archive");
  await session.open();
  await session.write(id, "Original");
  session.archive(id, true);
  await assert.rejects(session.write(id,"Stale draft"), /archived/);
  const other = date + "@deadbeef";
  await session.write(other,"Draft");
  await session.flush();
  assert.deepEqual(await load(session.dir),{[id]:"Original",[other]:"Draft"});
  assert.deepEqual(session.snapshot().archived.map(n => n.id),[id]);
  assert.deepEqual(session.snapshot().active.map(n => n.id),[other]);
});

it("compares the target archive under lock, allowing unrelated changes and a separate copy", async () => {
  const dir = "concurrent-archive";
  const another = date + "@cafe";
  await save(dir, id, "Before");
  await save(dir, another, "Another");
  const a = new SpaceSession(dir), b = new SpaceSession(dir);
  await a.open();
  await a.flush();
  await b.open();
  a.archive(id, true);
  await a.flush();
  await b.write(another, "Independent");
  await assert.rejects(b.write(id, "After"), /archived/);
  const copy = date + "@facade";
  await b.write(copy, "After");
  await b.flush();
  const c = new SpaceSession(dir);
  await c.open();
  await c.flush();
  assert.deepEqual(c.snapshot().archived.map(n => n.markdown), ["Before"]);
  assert.deepEqual((await load(dir)), { [id]: "Before", [another]: "Independent", [copy]: "After" });
});

it("checks a newly archived daily line before writing an override", async () => {
  const dir = "concurrent-line";
  const line = date + "@0";
  await save(dir, date, "- Original");
  const a = new SpaceSession(dir), b = new SpaceSession(dir);
  await a.open();
  await a.flush();
  await b.open();
  a.archive(line, true);
  await a.flush();
  await assert.rejects(b.write(line, "Override"), /archived/);
  assert.deepEqual(await load(dir), { [date]: "- Original" });
  a.archive(line, false);
  await a.flush();
  await b.write(line, "Restored");
  assert.equal((await load(dir))[line], "Restored");
});
