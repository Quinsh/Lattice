import assert from "node:assert/strict";
import { it } from "node:test";
import { LocalHybridEmbedder, cosineSimilarity } from "../src/engine/embedder.ts";
import { LatticeSemanticEngine } from "../src/engine/semanticEngine.ts";

const model = new LocalHybridEmbedder();

it("represents non-Latin text and programming terms without consulting inherited object properties", () => {
  for (const text of ["constructor", "한글", "數學", "ひらがな", "документ"]) {
    const vector = model.embedSync(text);
    assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-6, text);
  }
  for (const [topic, similar, unrelated] of [
    ["부산 해변", "부산 여행", "사과를 먹다"],
    ["預約牙醫", "牙醫檢查", "明天早上"],
  ]) {
    const query = model.embedSync(topic);
    assert.ok(cosineSimilarity(query, model.embedSync(similar)) >
      cosineSimilarity(query, model.embedSync(unrelated)) + 0.2);
  }
});

it("keeps collisions from consistently pulling unrelated long documents together", () => {
  // No common vocabulary or semantic anchors. The old projection derived
  // the sign from the same low bit as the bucket and scored these near 0.73.
  let seed = 577;
  const letter = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return String.fromCharCode(97 + seed % 26);
  };
  const word = () => Array.from({ length: 10 }, letter).join("");
  const paragraph = () => model.embedSync(Array.from({ length: 100 }, word).join(" "));
  for (let i = 0; i < 24; i++) {
    assert.ok(Math.abs(cosineSimilarity(paragraph(), paragraph())) < 0.25);
  }
});

it("accepts the legacy model setting but replaces incompatible vectors and keeps positions", async () => {
  const notes = [{ id: "n", text: "客廳", date: "2026-01-10", isTask: false, isCompleted: false }];
  const engine = new LatticeSemanticEngine({ modelId: "local-hybrid-v1", deferLayout: true });
  await engine.processNotes(notes);
  const old = engine.exportCache();
  old.modelRevision = "local-hybrid-v1";
  old.entries.n.vector.fill(0);
  old.entries.n.autoPosition = { x: 44, y: 9 };
  engine.loadCache(old);
  const graph = await engine.processNotes(notes);
  assert.equal(graph.modelRevision, "local-hybrid-v2");
  assert.deepEqual(graph.nodes[0].position, old.entries.n.autoPosition);
  assert.deepEqual(engine.exportCache().entries.n.vector, model.embedSync(notes[0].text));
});
