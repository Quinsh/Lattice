import { it } from "node:test";
import assert from "node:assert/strict";
import { pinNote, unpinNote } from "../src/layoutStore.ts";
import { SpaceSession } from "../src/spaceSession.ts";
import { load } from "../src/storage.ts";

type Expected = { text: string; archived: boolean; position?: [number, number] };

async function reopen(dir: string, expected: Map<string, Expected>) {
  const session = new SpaceSession(dir);
  await session.open();
  await session.flush();
  const { active, archived, layout, ready, notes } = session.snapshot();
  assert(ready);
  assert.equal(notes.length, expected.size);
  assert.equal(new Set(notes.map(n => layout.notes[n.id].captureOrder)).size, expected.size);
  assert.deepEqual(await load(dir), Object.fromEntries([...expected].map(([id,m]) => [id, m.text])));
  for (const [id, entry] of expected) {
    const record = layout.notes[id];
    assert.equal(notes.find(n => n.id === id)?.markdown, entry.text);
    assert.equal(archived.some(n => n.id === id), entry.archived);
    assert.equal(active.some(n => n.id === id), !entry.archived);
    assert.equal(record.pinned, !!entry.position);
    if (entry.position) assert.deepEqual([record.x, record.y], entry.position);
  }
  return session;
}

it("preserves a reference notebook through 900 edits and layout actions across 84 reopens", async () => {
  // Identical IDs in different Spaces must never share content or positions.
  let seed = 123457;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  const date = "2026-12-12";
  for (const dir of ["one", "two", "three"]) {
    const expected = new Map<string, Expected>();
    let s = await reopen(dir, expected);
    for (let i = 0; i < 300; ++i) {
      const id = date + "@ab" + random(30).toString(16);
      const text = "## " + dir + " " + i + "\r\n\r\n- [ ] 한글 中文 🌱 café\r\n";
      const entry = expected.get(id);
      if (!entry) {
        await s.write(id, text);
        expected.set(id, { text, archived: false });
      } else if (entry.archived) {
        assert(s.archive(id, false));
        entry.archived = false;
      } else {
        const action = random(5);
        if (action < 2) {
          await s.write(id, text);
          entry.text = text;
        } else if (action === 2) {
          assert(s.archive(id, true));
          entry.archived = true;
        } else if (action === 3) {
          s.updateLayout(unpinNote(s.snapshot().layout, id));
          delete entry.position;
        } else {
          entry.position = [random(99) - 45.5, random(33) - 10.5];
          s.updateLayout(pinNote(s.snapshot().layout, id, date, ...entry.position));
        }
      }
      if (i % 11 === 10 || i === 299) {
        await s.flush();
        assert(!s.hasUnsavedLayout);
        s = await reopen(dir, expected);
      }
    }
  }
});
