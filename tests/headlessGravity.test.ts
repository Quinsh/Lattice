import assert from "node:assert/strict";
import { it } from "node:test";
import { LatticeSemanticEngine, type AtomicNote } from "../src/engine/semanticEngine.ts";

const note = (id: string, text: string, x: number, pinned = false): AtomicNote => ({
  id, text, date: "2026-01-01", isTask: false, isCompleted: false, pinned, position: { x, y: 0 },
});

it("moves a reassigned follower on incremental add and edit while leaving another pin's group still", async () => {
  // Isolate wikilink and tag attraction. The backup pin never appears in
  // the sparse graph and the duplicate is far from both pin groups.
  const engine = new LatticeSemanticEngine({ maxNominationsPerNote: 0, similarityThreshold: 1 });
  const notes = [
    note("first", "# alpha\n\nLocal tax advice", -1600, true),
    note("backup", "Archive review #blue", 1600, true),
    note("follower", "Compare [[alpha]] with #blue.", -1450),
    note("distant", "# garden", 6400, true),
    note("steady", "Plant [[garden]] flowers", 6600),
  ];
  const initial = await engine.processNotes(notes);
  const before = engine.exportCache().entries;
  assert.ok(before.follower.autoPosition!.x < -1300);
  const duplicate = note("duplicate", "# alpha\n\nBike repair guide", 0);
  const added = await engine.onNoteAdded(duplicate, initial.nodes);
  const after = engine.exportCache().entries;
  assert.deepEqual(added.newEdges, []);
  assert.ok(after.follower.autoPosition!.x > 1300, "ambiguous title should let the tag win");
  assert.deepEqual(after.steady.autoPosition, before.steady.autoPosition);

  await engine.onNoteAdded({ ...duplicate, text: "# bike repair" }, [...initial.nodes, added.node]);
  const restored = engine.exportCache().entries;
  assert.ok(restored.follower.autoPosition!.x < -1300, "unique title should win again");
  assert.deepEqual(restored.steady.autoPosition, before.steady.autoPosition);
});
