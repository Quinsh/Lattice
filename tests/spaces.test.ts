import assert from "node:assert/strict";
import { it } from "node:test";
import { createSpace, listSpaces } from "../src/spaces.ts";
import { SpaceSession } from "../src/spaceSession.ts";
import { eraseSpaceNotes, load, parse, save } from "../src/storage.ts";
import { loadLayout, pinNote } from "../src/layoutStore.ts";

it("preserves the original Space and isolates files and pins across Spaces", async () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  try {
    storage.set("lattice-days", JSON.stringify({
      "2026-12-10": "- First",
      "2026-12-11": "- Second",
    }));
    const [original] = await listSpaces("");
    assert.equal(original.name, "Space");
    const project = await createSpace("", "  Project  ");
    const other = await createSpace("", "Other");
    assert.equal(project.name, "Project");
    assert.ok((await listSpaces("")).some((s) => s.dir === project.dir));
    await assert.rejects(createSpace("", "project"), /already exists/);
    await assert.rejects(createSpace("", "../escape"));
    await assert.rejects(createSpace("", " "));
    const id = "2026-12-10@0";
    const session = new SpaceSession(project.dir);
    await session.open();
    await session.write(id, "Only in Project");
    session.updateLayout(pinNote(session.snapshot().layout, id, "2026-12-10", -1e6, 2e6));
    await session.flush();
    assert.deepEqual(parse(await load(original.dir)).map((n) => n.text), ["First", "Second"]);
    assert.deepEqual(await load(other.dir), {});
    assert.equal((await load(project.dir))[id], "Only in Project");
    assert.equal((await loadLayout(project.dir)).notes[id].x, -1e6);
    assert.equal((await loadLayout(original.dir)).notes[id], undefined);

    const snapshot = await load(project.dir);
    await save(project.dir, id, "Changed after opening the dialog");
    await assert.rejects(eraseSpaceNotes(project.dir, snapshot), /Notes changed/);
    assert.equal((await load(project.dir))[id], "Changed after opening the dialog");
    await eraseSpaceNotes(project.dir, await load(project.dir));
    assert.deepEqual(await load(project.dir), {});
    assert.ok((await listSpaces("")).some((s) => s.dir === project.dir));
    assert.equal(parse(await load(original.dir)).length, 2);
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

it("preserves concurrent creations and rejects aliased browser Space directories", async () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  try {
    await Promise.all([createSpace("", "A"), createSpace("", "B")]);
    assert.deepEqual((await listSpaces("")).map(s => s.name), ["Space", "A", "B"]);
    for (const list of [[["Accidental", ""]], [["X", "abc"], ["Y", "abc"]], [["Space", "abc"]]]) {
      storage.set("lattice-spaces:", JSON.stringify(list));
      await assert.rejects(listSpaces(""), /damaged/);
      await assert.rejects(createSpace("", "C"), /damaged/);
      assert.equal(storage.get("lattice-spaces:"), JSON.stringify(list));
    }
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});
