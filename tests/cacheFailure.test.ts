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

it("keeps a single cache writer per folder after a wait expires and only retains the newest snapshot", async () => {
  const { queueCacheUpdate, waitForCache } = await import("../src/cacheQueue.ts");
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const first = queueCacheUpdate("delayed", async () => {
    events.push("first");
    await release.promise;
    events.push("released");
    throw Error("Full disk");
  });
  await waitForCache(first, 5);
  const next = queueCacheUpdate("delayed", async () => { events.push("superseded"); });
  const current = queueCacheUpdate("delayed", async () => { events.push("latest"); });
  assert.equal(next, current);
  await queueCacheUpdate("elsewhere", async () => { events.push("independent"); });
  assert.deepEqual(events, ["first", "independent"]);
  release.resolve();
  await current;
  assert.deepEqual(events, ["first", "independent", "released", "latest"]);
  await queueCacheUpdate("delayed", async () => { events.push("reopened"); });
  assert.equal(events.at(-1), "reopened");
});

it("queues cache removal after a stalled write instead of reviving the previous index", async () => {
  const { queueCacheUpdate } = await import("../src/cacheQueue.ts");
  const release = Promise.withResolvers<void>();
  let content = "";
  const initial = queueCacheUpdate("erased", async () => {
    await release.promise;
    content = "old";
  });
  await Promise.resolve();
  const cleared = queueCacheUpdate("erased", async () => { content = ""; });
  release.resolve();
  await Promise.all([initial, cleared]);
  assert.equal(content, "");
});
