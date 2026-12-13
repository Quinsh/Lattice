import assert from "node:assert/strict";
import { it } from "node:test";
import { SpaceSession } from "../src/spaceSession.ts";
import { writeBrowserFiles } from "../src/browserFiles.ts";
import { load, save } from "../src/storage.ts";
import { loadLayoutSnapshot, pinNote } from "../src/layoutStore.ts";

const date = "2026-12-09", line = date + "@1";
const source = "- First\n- Second";
const changed = "- Added\n- First\n- Second";
async function open(dir:string) {
  const session = new SpaceSession(dir);
  await session.open();
  await session.flush();
  return session;
}

it("blocks an archive if a daily line changed during this session",async () => {
  const dir = "legacy-insertion";
  await save(dir,date,source);
  const s = await open(dir);
  const {raw} = await loadLayoutSnapshot(dir);
  await save(dir,date,changed);
  s.archive(line,true);
  await assert.rejects(s.flush(), /Unsaved layout/);
  assert.equal(s.hasUnsavedLayout,true);
  assert.equal((await loadLayoutSnapshot(dir)).raw,raw);
  const next = await open(dir);
  assert.deepEqual(next.snapshot().active.map(n=>n.text),["Added","First","Second"]);
  assert.equal(next.snapshot().legacyConflicts.length,0);
});

it("never moves an old pin or archive onto an inserted row, and recovers if the earlier order returns",async () => {
  const dir = "legacy-pin-and-archive";
  await save(dir,date,source);
  const s = await open(dir);
  s.updateLayout(pinNote(s.snapshot().layout,line,date,5,-4));
  s.archive(line,true);
  await s.flush();
  const {raw} = await loadLayoutSnapshot(dir);
  await save(dir,date,changed);
  const newer = await open(dir);
  assert.equal(newer.snapshot().readOnlyLayout,true);
  assert.deepEqual(newer.snapshot().active.map(n=>n.text),["Added","First","Second"]);
  assert.equal(newer.snapshot().layout.notes[line].pinned,false);
  assert.equal(newer.snapshot().legacyConflicts[0].text,"- First");
  assert.equal((await loadLayoutSnapshot(dir)).raw,raw);
  await assert.rejects(newer.write(line,"trap"),/line moved/);
  await assert.rejects(newer.erase(), /Reload/);
  await save(dir,date,source);
  const restored = await open(dir);
  assert.deepEqual(restored.snapshot().archived.map(n=>n.text),["Second"]);
  assert.equal(restored.snapshot().layout.notes[line].x,5);
  assert.equal((await loadLayoutSnapshot(dir)).raw,raw);
});

it("keeps an edited document and exposes the changed underlying line rather than losing it silently", async () => {
  const dir = "legacy-override";
  await save(dir,date,source);
  const s = await open(dir);
  await s.write(line,"Revised");
  await s.flush();
  await save(dir,date,changed);
  const newer = await open(dir);
  assert.deepEqual(newer.snapshot().legacyConflicts,[{date,line:2,document:line+".md",text:"- First"}]);
  assert.deepEqual(newer.snapshot().active.map(n=>n.text),["Added","Revised","Second"]);
  assert.deepEqual(await load(dir),{[date]:changed,[line]:"Revised"});
});

it("allows unchanged lines across newlines and safe append after existing overrides",async () => {
  const dir = "legacy-append";
  await save(dir,date,source);
  const s = await open(dir);
  await s.write(line, "Revised");
  await s.flush();
  await save(dir,date,source.replace("\n","\r\n")+"\r\n- Third");
  const newer = await open(dir);
  assert.equal(newer.snapshot().readOnlyLayout,false);
  assert.deepEqual(newer.snapshot().active.map(n=>n.text),["First","Revised","Third"]);
});

it("protects a blank or absent row already occupied by a separate document", async () => {
  for (const [dir, day] of [["before-blank", "- First\n  \r\n- Third"], ["before-end", "- First"]]) {
    writeBrowserFiles(dir, JSON.stringify({ [date]: day, [line]: "Standalone" }));
    const original = await open(dir);
    original.archive(line, true);
    await original.flush();
    const { raw } = await loadLayoutSnapshot(dir);
    const inserted = "- First\n- New line\n- Third";
    await save(dir, date, inserted);
    const newer = await open(dir);
    assert.deepEqual(newer.snapshot().legacyConflicts, [
      { date, line: 2, document: line + ".md", text: "- New line" },
    ]);
    assert.deepEqual(newer.snapshot().archived.map(note => note.text), ["Standalone"]);
    assert.deepEqual(await load(dir), { [date]: inserted, [line]: "Standalone" });
    assert.equal((await loadLayoutSnapshot(dir)).raw, raw);
    await save(dir, date, day);
    assert.equal((await open(dir)).snapshot().readOnlyLayout, false);
  }
});

it("protects a numbered standalone document even before its daily scratchpad exists", async () => {
  const dir = "before-day";
  const modern = date + "@7fd4399c-d799-4835-ae69-89a8b78db607";
  writeBrowserFiles(dir, JSON.stringify({ [line]: "Standalone", [modern]: "Unrelated" }));
  const session = await open(dir);
  session.archive(line, true);
  await session.flush();
  const { raw, layout } = await loadLayoutSnapshot(dir);
  assert.equal(layout.notes[modern].legacyLineHash, undefined);
  await save(dir, date, source);
  const reopened = await open(dir);
  assert.deepEqual(reopened.snapshot().legacyConflicts, [
    { date, line: 2, document: line + ".md", text: "- Second" },
  ]);
  await assert.rejects(reopened.erase(), /Reload/);
  assert.deepEqual(reopened.snapshot().archived.map(n => n.text), ["Standalone"]);
  assert.deepEqual(await load(dir), { [date]: source, [line]: "Standalone", [modern]: "Unrelated" });
  assert.equal((await loadLayoutSnapshot(dir)).raw, raw);
});

it("also reserves a recovered numbered document written into an empty Space", async () => {
  const dir = "numbered-recovery";
  const session = await open(dir);
  await session.write(line, "Recovered");
  await session.flush();
  await save(dir, date, source);
  const reopened = await open(dir);
  assert.equal(reopened.snapshot().legacyConflicts[0]?.document, line + ".md");
  assert.deepEqual(await load(dir), { [date]: source, [line]: "Recovered" });
});

it("does not coalesce a reservation past its numbered save when another write arrives", async () => {
  const dir = "parallel-recovery";
  const session = await open(dir);
  const first = date + "@0";
  await Promise.all([session.write(first, "One"), session.write(line, "Two")]);
  await session.flush();
  assert.deepEqual(await load(dir), { [first]: "One", [line]: "Two" });
  await save(dir, date, source);
  const reopened = await open(dir);
  assert.deepEqual(reopened.snapshot().legacyConflicts.map(c => c.line), [1, 2]);
});
