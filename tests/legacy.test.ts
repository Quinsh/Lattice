import assert from "node:assert/strict";
import { it } from "node:test";
import { createWikilinkIndex } from "../src/engine/wikilinks.ts";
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

it("retains the override binding while its numbered file is missing and after it returns", async () => {
  const dir = "temporarily-missing";
  await save(dir, date, source);
  const session = await open(dir);
  await session.write(line, "Revised");
  const { layout, raw } = await loadLayoutSnapshot(dir);
  assert.equal(layout.notes[line].legacyOverride, true);
  writeBrowserFiles(dir, JSON.stringify({ [date]: changed }));
  const missing = await open(dir);
  assert.deepEqual(missing.snapshot().active.map(n => n.text), ["Added", "First", "Second"]);
  assert.deepEqual(missing.snapshot().legacyConflicts, [{ date, line: 2, text: "- First", document: undefined }]);
  assert.equal((await loadLayoutSnapshot(dir)).raw, raw);
  await assert.rejects(missing.write(line, "Wrong document"), /line moved/);
  writeBrowserFiles(dir, JSON.stringify({ [date]: changed, [line]: "Revised" }));
  const restored = await open(dir);
  assert.deepEqual(restored.snapshot().legacyConflicts, [
    { date, line: 2, text: "- First", document: line + ".md" },
  ]);
  await assert.rejects(restored.erase(), /Reload/);
  assert.equal((await loadLayoutSnapshot(dir)).raw, raw);
  await save(dir, date, source);
  assert.equal((await open(dir)).snapshot().legacyConflicts.length, 0);
});

it("preserves pre-marker fingerprints during partial reads and migrates just the returning document", async () => {
  const dir = "before-markers";
  await save(dir, date, source);
  const original = await open(dir);
  const { legacyLineHash } = original.snapshot().layout.notes[line];
  assert.equal(original.snapshot().layout.notes[line].legacyOverride, undefined);
  // A previous release wrote a separate file, which did not arrive with
  // the edited journal. A new capture and unrelated pin must not rebind it.
  await save(dir, date, changed);
  const incomplete = await open(dir);
  const other = date + "@abc";
  await incomplete.write(other, "Unrelated");
  incomplete.updateLayout(pinNote(incomplete.snapshot().layout, other, date, -11, 9));
  await incomplete.flush();
  const { layout } = await loadLayoutSnapshot(dir);
  assert.equal(layout.notes[line].legacyLineHash, legacyLineHash);
  writeBrowserFiles(dir, JSON.stringify({ ...await load(dir), [line]: "Revised" }));
  assert.equal((await open(dir)).snapshot().legacyConflicts[0]?.text, "- First");
  await save(dir, date, source);
  await open(dir);
  const migrated = (await loadLayoutSnapshot(dir)).layout;
  assert.deepEqual(migrated.notes[line], { ...layout.notes[line], legacyOverride: true });
  assert.deepEqual(migrated.notes[other], layout.notes[other]);
});

it("allows ordinary unpinned journal changes and binds only the explicitly edited, pinned or archived row", async () => {
  for (const action of ["edit", "pin", "archive"]) {
    const dir = "ordinary-change-" + action;
    await save(dir, date, source);
    const before = (await open(dir)).snapshot().layout;
    await save(dir, date, changed);
    const session = await open(dir);
    assert.equal(session.snapshot().readOnlyLayout, false);
    if (action === "edit") await session.write(line, "New document");
    if (action === "pin") session.updateLayout(pinNote(session.snapshot().layout, line, date, 7, -8));
    if (action === "archive") session.archive(line, true);
    await session.flush();
    const reloaded = (await open(dir)).snapshot();
    assert.equal(reloaded.legacyConflicts.length, 0);
    assert.equal(reloaded.layout.notes[line].legacyLineHash, before.notes[date + "@0"].legacyLineHash);
    assert.deepEqual(reloaded.layout.notes[date + "@0"], before.notes[date + "@0"]);
    if (action === "edit") assert.equal((await load(dir))[line], "New document");
    if (action === "pin") assert.equal(reloaded.layout.notes[line].x, 7);
    if (action === "archive") assert.equal(reloaded.archived[0].text, "First");
  }
});

it("rejects a late override before rebinding an older layout, including a failed first edit", async () => {
  for (const action of ["edit", "pin", "archive"]) {
    const dir = "late-override-" + action;
    await save(dir, date, source);
    await open(dir);
    await save(dir, date, changed);
    const session = await open(dir);
    const { raw } = await loadLayoutSnapshot(dir);
    writeBrowserFiles(dir, JSON.stringify({ [date]: changed, [line]: "Restored" }));
    if (action === "edit") await assert.rejects(session.write(line, "Wrong file"), /may override this scratchpad line/);
    else {
      if (action === "pin") session.updateLayout(pinNote(session.snapshot().layout, line, date, 5, 7));
      else session.archive(line, true);
      await assert.rejects(session.flush(), /Unsaved layout/);
    }
    assert.equal((await loadLayoutSnapshot(dir)).raw, raw);
    const restored = await open(dir);
    assert.equal(restored.snapshot().legacyConflicts[0]?.text, "- First");
    assert.deepEqual(await load(dir), { [date]: changed, [line]: "Restored" });
  }
});

it("keeps every original nonempty covered line in physical order even without an older layout", async () => {
  const dir = "missing-original-layout";
  const later = "2026-12-12";
  const files = {
    [date]: "- One\r\n- Two", [line]: "Revised",
    [later]: "  - First  \r\n \r\n- Third\n- Unchanged",
    [later+"@2"]: "Revision", [later+"@1"]: "Unrelated", [later+"@0"]: "Active",
  };
  writeBrowserFiles(dir, JSON.stringify(files));
  const s = await open(dir);
  assert.deepEqual(s.originalLines, [
    { id:later+"@0", text:"  - First  ", location:later+".md · Line 1" },
    { id:later+"@2", text:"- Third", location:later+".md · Line 3" },
    { id:line, text:"- Two", location:date+".md · Line 2" },
  ]);
  assert.deepEqual(await load(dir),files);
});

it("reserves the layout of an unavailable revision even over an unchanged scratchpad line", async () => {
  const dir = "missing-revision";
  await save(dir,date,source);
  const earlier = await open(dir);
  await earlier.write(line,"Revised in a separate file");
  earlier.updateLayout(pinNote(earlier.snapshot().layout,line,date,15,30));
  await earlier.flush();
  const previous = (await loadLayoutSnapshot(dir)).layout.notes[line];
  writeBrowserFiles(dir,JSON.stringify({[date]:source}));
  const partial = await open(dir);
  assert.deepEqual(partial.snapshot().active.map(n => n.text),["First"]);
  assert.deepEqual(partial.originalLines,[{
    id:line,text:"- Second",location:date + ".md · Line 2",unavailable:true,
  }]);
  assert.match(partial.snapshot().warnings.join(" "),/numbered note/);
  assert.equal(partial.snapshot().readOnlyLayout,false);
  assert.equal(partial.archive(line,true),false);
  partial.updateLayout(pinNote(partial.snapshot().layout,line,date,120,150));
  await assert.rejects(partial.write(line,"Wrong document"),/unavailable/);
  await assert.rejects(partial.erase(),/Reload/);
  await partial.write(date+"@abc","Separate copy");
  partial.updateLayout(pinNote(partial.snapshot().layout,date+"@0",date,-120,100));
  await partial.flush();
  assert.deepEqual(partial.snapshot().active.map(n => n.text),["First","Separate copy"]);
  assert.deepEqual((await loadLayoutSnapshot(dir)).layout.notes[line],previous);
  writeBrowserFiles(dir,JSON.stringify({...await load(dir), [line]:"Revised in a separate file"}));
  const resumed = (await open(dir)).snapshot();
  assert.equal(resumed.active.find(n => n.id === line)?.text,"Revised in a separate file");
  assert.equal(resumed.warnings.length,0);
  assert.deepEqual(resumed.layout.notes[line],previous);
  assert.equal(resumed.layout.notes[date+"@0"].x,-120);
});

it("keeps fingerprinted links on a revised row after saving, reloading and losing its old journal", async () => {
  const dir = "journal-link-revision";
  await save(dir,date,source);
  const original = await open(dir);
  const fingerprint = original.snapshot().active.find(n => n.id === line)?.journalHash;
  assert.match(fingerprint!,/^[a-f0-9]{16}$/);
  const ref = line + "#" + fingerprint;
  await original.write(date + "@abc", "See [[" + ref + "|Second]]");
  await original.write(line,"Revised separately");
  await original.flush();
  const check = (s:SpaceSession) => {
    const links = createWikilinkIndex(s.snapshot().active);
    assert.equal(links.resolve(ref)?.markdown,"Revised separately");
    assert.equal(links.outgoing(date + "@abc")[0]?.id,line);
  };
  check(original);
  check(await open(dir));
  const saved = await load(dir);
  assert.equal(saved[date],source);
  delete saved[date];
  writeBrowserFiles(dir,JSON.stringify(saved));
  check(await open(dir));
});

it("reserves a missing revision's ID even when a different line shifts into view", async () => {
  const dir = "journal-missing-revision-redirect";
  const reference = date + "@ace";
  await save(dir,date,source);
  const initial = await open(dir);
  await initial.write(line,"Budget");
  await initial.write(reference,"Meeting\n\nSee [[" + line + "|Budget]]");
  await initial.flush();
  const saved = await load(dir);
  const revision = saved[line];
  delete saved[line];
  saved[date] = "- Rental contract\n- Invoice\n" + source;
  writeBrowserFiles(dir, JSON.stringify(saved));
  const missing = await open(dir);
  for (const phase of ["open", "reparse"]) {
    if (phase === "reparse") await missing.write(date + "@bee","Separate note");
    const links = createWikilinkIndex(missing.snapshot().active);
    assert.equal(links.resolve("Invoice")?.id,line);
    assert.equal(links.resolve(line),undefined,phase);
    assert.equal(links.incoming(line).length,0,phase);
    assert.equal(links.outgoing(reference).length,0,phase);
  }
  writeBrowserFiles(dir,JSON.stringify({...await load(dir),[line]:revision}));
  const restored = createWikilinkIndex((await open(dir)).snapshot().active);
  assert.equal(restored.resolve(line)?.text,"Budget");
  assert.equal(restored.incoming(line)[0]?.id,reference);
});

it("never claims another session's reservation when its numbered revision goes offline", async () => {
  for (const pinned of [false, true]) {
    const dir = "other-reservation-" + pinned;
    await save(dir, date, source);
    const stale = await open(dir), editor = await open(dir);
    await editor.write(line, "Edited elsewhere");
    if (pinned) editor.updateLayout(pinNote(editor.snapshot().layout, line, date, 15, 30));
    await editor.flush();
    const original = await load(dir), layout = await loadLayoutSnapshot(dir);
    assert.ok(layout.layout.notes[line].legacyOverride);
    writeBrowserFiles(dir, JSON.stringify({ [date]: source }));
    await assert.rejects(stale.write(line, "Stale edit"), /Save as copy/);
    await assert.rejects(stale.write(line, "Retry"), /Save as copy/);
    assert.deepEqual(await load(dir), { [date]: source });
    assert.equal((await loadLayoutSnapshot(dir)).raw, layout.raw);
    writeBrowserFiles(dir, JSON.stringify(original));
    const restored = await open(dir);
    assert.equal(restored.snapshot().active.find(n => n.id === line)?.text, "Edited elsewhere");
    assert.equal(restored.snapshot().layout.notes[line].pinned, pinned);
  }
});

it("keeps failed reservations out of later writes and permits a verified retry", async t => {
  const records = new Map<string,string>();
  let offline: "reads" | "writes" | "" = "";
  const prior = Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem(key: string) {
      if (offline === "reads" && key.startsWith("lattice-layout:")) throw new Error("Layout unreachable");
      return records.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (offline && key.startsWith("lattice-layout:")) throw new Error("No space");
      records.set(key,value);
    },
    removeItem(key: string) { records.delete(key); },
  }});
  t.after(() => prior ? Object.defineProperty(globalThis,"localStorage",prior) : Reflect.deleteProperty(globalThis,"localStorage"));
  for (const failure of ["reads", "writes"] as const) {
    for (const action of ["copy", "pin", "retry"]) {
      const dir = "unconfirmed-" + failure + action;
      await save(dir,date,source);
      const session = await open(dir);
      const raw = (await loadLayoutSnapshot(dir)).raw;
      offline = failure;
      await assert.rejects(session.write(line,"Revised"));
      offline = "";
      assert.equal((await loadLayoutSnapshot(dir)).raw,raw);
      assert.equal(session.snapshot().layout.notes[line].legacyOverride,undefined);
      assert.equal(session.snapshot().readOnlyLayout,false);
      if (action === "retry") await session.write(line, "Revised");
      if (action === "pin") session.updateLayout(pinNote(session.snapshot().layout, date+"@0", date, 0, 200));
      if (action === "copy") await session.write(date+"@abc", "Revised");
      await session.flush();
      const restored = (await open(dir)).snapshot();
      assert.equal(restored.warnings.length,0);
      assert.equal(restored.active.find(note => note.id === line)?.text,action === "retry" ? "Revised" : "Second");
      assert.equal(restored.layout.notes[line].legacyOverride,action === "retry" ? true : undefined);
      if (action === "pin") assert.equal(restored.layout.notes[date+"@0"].y,200);
      if (action === "copy") assert.equal((await load(dir))[date+"@abc"],"Revised");
      assert.equal((await load(dir))[date],source);
    }
  }
});

it("retains a concurrent pin while confirming the first scratchpad write", async () => {
  const dir = "scratchpad-pin";
  await save(dir,date,source);
  const session = await open(dir);
  const writing = session.write(line,"Revised");
  await Promise.resolve();
  session.updateLayout(pinNote(session.snapshot().layout, date+"@0", date, 20, 80));
  await writing;
  await session.flush();
  const reloaded = (await open(dir)).snapshot();
  assert.equal(reloaded.layout.notes[date+"@0"].x,20);
  assert.ok(reloaded.layout.notes[line].legacyOverride);
  assert.equal(reloaded.active.find(n => n.id === line)?.text,"Revised");
});

it("gives a preexisting numbered revision its original fingerprint on the first open", async () => {
  const dir = "scratchpad-first-binding";
  writeBrowserFiles(dir,JSON.stringify({[date]:source,[line]:"Previously revised"}));
  const first = (await open(dir)).snapshot();
  const row = first.active.find(n => n.id === line)!;
  const again = (await open(dir)).snapshot().active.find(n => n.id === line)!;
  assert.match(row.journalHash!,/^[a-f0-9]{16}$/);
  assert.equal(row.journalHash,first.layout.notes[line].legacyLineHash);
  assert.equal(again.journalHash,row.journalHash);
  assert.equal(row.markdown,"Previously revised");
});
