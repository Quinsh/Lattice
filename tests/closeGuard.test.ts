import assert from "node:assert/strict";
import { it } from "node:test";
import { CloseGuard } from "../src/closeGuard.ts";

const safe = {
  blocked: () => false,
  flushCache: async () => {},
  flushWrites: async () => {},
};

it("drains authored work after derived cache I/O and only authorizes one simultaneous Quit", async () => {
  const guard = new CloseGuard();
  const barrier = Promise.withResolvers<void>();
  const work: string[] = [];
  guard.attach({
    ...safe,
    flushCache: () => barrier.promise,
    flushWrites: async () => { work.push("committed"); },
  });
  const first = guard.allowClose();
  assert.equal(await guard.allowClose(), false);
  work.push("pin");
  barrier.resolve();
  assert.equal(await first, true);
  assert.deepEqual(work, ["pin", "committed"]);
});

it("vetoes a stale request when switching Spaces, even if cleanup runs late", async () => {
  const guard = new CloseGuard();
  const old = guard.attach(safe);
  const first = guard.allowClose();
  const current = guard.attach({ ...safe, blocked: () => true });
  old();
  assert.equal(await first, false);
  assert.equal(await guard.allowClose(), false);
  current();
  assert.equal(await guard.allowClose(), true);
});

it("keeps the window for outstanding errors or a new unprotected draft during a flush", async () => {
  const guard = new CloseGuard();
  let failed = true;
  let dirty = false;
  guard.attach({
    ...safe,
    blocked: () => dirty,
    flushWrites: async () => {
      if (failed) throw new Error("Layout changed on disk");
      dirty = true;
    },
  });
  assert.equal(await guard.allowClose(), false);
  failed = false;
  assert.equal(await guard.allowClose(), false);
  guard.attach(safe);
  assert.equal(await guard.allowClose(), true);
});
