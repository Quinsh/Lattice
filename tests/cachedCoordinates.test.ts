import assert from "node:assert/strict";
import { it } from "node:test";
import { LatticeSemanticEngine } from "../src/engine/semanticEngine.ts";

it("drops unusable cached positions independently of valid vectors and other positions", async () => {
  const notes = ["first", "second", "third"].map(id => ({
    id, text: id, date: "2026-01-01", isTask: false, isCompleted: false,
  }));
  const engine = new LatticeSemanticEngine({ deferLayout: true });
  await engine.processNotes(notes);
  const cache = engine.exportCache();
  const valid = { x: 2 ** 20, y: -12.25 };
  cache.entries.first.autoPosition = { x: 1e308, y: 0 };
  cache.entries.second.autoPosition = { x: 0, y: -1e308 };
  cache.entries.third.autoPosition = valid;
  engine.loadCache(cache);
  const restored = await engine.restoreNotes(notes);
  assert.ok(restored, "geometry damage alone should not require embedding the notes again");
  assert.deepEqual(restored.nodes.map(n => n.position), [undefined, undefined, valid]);
  const before = engine.exportCache();
  for (const { id } of notes) assert.deepEqual(before.entries[id].vector, cache.entries[id].vector);

  const version = engine.cacheVersion;
  engine.updateAutoPositions({ first: { x: -1e308, y: 20 }, third: { x: 10, y: 1e308 } });
  assert.deepEqual(engine.exportCache(), before);
  assert.equal(engine.cacheVersion, version);
});
