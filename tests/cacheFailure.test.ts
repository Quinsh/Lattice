import { it } from "node:test";
import assert from "node:assert/strict";
import { loadSemanticCache, saveSemanticCache } from "../src/layoutStore.ts";

it("blocked cache access cannot hang a Space or consume the draft quota", async () => {
  let closed = 0;
  const open = () => {
    const request = { result: { close: () => closed++ }, onblocked() {}, onsuccess() {} };
    queueMicrotask(() => {
      request.onblocked();
      request.onsuccess();
    });
    return request;
  };
  Object.defineProperty(globalThis, "indexedDB", { value: {open}, configurable: true });
  let writes = 0;
  Object.defineProperty(globalThis, "localStorage", { value: {
    getItem: () => null, setItem: () => writes++, removeItem: () => {},
  }, configurable: true });
  try {
    assert.equal(await loadSemanticCache("blocked"), null);
    await assert.rejects(saveSemanticCache("blocked", {
      version: 1, dimension: 384, modelRevision: "local-hybrid-v1", entries: {},
    }));
    assert.equal(writes, 0);
    assert.equal(closed, 2);
  } finally {
    Reflect.deleteProperty(globalThis, "indexedDB");
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});
