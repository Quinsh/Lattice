// Time from a keyboard pin to durable geometry with regular motion enabled.
// The reviewer's mixed-size fixture uses frequent templates to provoke crowding.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";

const [directory = "dist", repetitions = "3", sizes = "40,180", variant] = process.argv.slice(2);
assert(!variant || variant === "--reduced");
const viewport = { width: 1320, height: 840 };
const subjects = [
  "Railway journeys", "Night train", "Trip to Osaka", "Summer abroad", "Weekly shopping list",
  "Lunch with Paul", "Notes from the ferry", "Small parks", "Settle dinner bill",
  "A new menu for breakfast", "Draft a letter to Eva", "Technicolor flowers", "Turnpike receipts",
  "River crossings", "July arrangements", "Quiet afternoons", "Books for Anne", "建築と自然",
  "Pottery workshop", "Repotting the peace lily",
];
const lines = [
  "\n\n- [ ] Come up with a shortlist\n- [x] Compare costs with Mary\n- [ ] Check which option has more flexible dates",
  "\n\nMy favorite memory from this week was the warm color of the sun on the windowsill.",
  "\n\nOnce the new room is finished, will there be a writing desk for guests?", "",
  "\n\n- Early\n- Late\n- Perhaps tomorrow", "\n\n- [x] Turn off notifications\n- [x] Stick to the time limit",
  "\n\nThink of a lovely way to celebrate.\n\n> Now is the perfect time.",
];
const server = await preview({ configFile: false, logLevel: "error", build: { outDir: resolve(directory) },
  preview: { host: "127.0.0.1", port: 0 } });
const origin = new URL(server.resolvedUrls.local[0]).origin;
let browser;
async function trial(size) {
  const files = Object.fromEntries(Array.from({ length: size }, (_, i) => [
    "2026-12-12@" + (i + 1), (i % 11 === 0 ? "- [ ] " : i % 13 === 0 ? "- [x] " : "# ") +
      subjects[i % subjects.length] + " · " + (i + 1) + lines[i % lines.length],
  ]));
  const context = await browser.newContext({
    viewport, reducedMotion: variant ? "reduce" : "no-preference", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: "lattice-days", value: JSON.stringify(files) },
    ] }] },
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await context.route("**/*", route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      errors.push("Nonlocal request");
      return route.abort();
    });
    await page.addInitScript(() => {
      const put = IDBObjectStore.prototype.put;
      let previous;
      IDBObjectStore.prototype.put = function (raw, ...keys) {
        if (this.name === "semantic-cache") {
          const sig = raw.match(/"settledLayout":"([^"]+)"/)?.[1];
          if (sig && sig !== previous) {
            previous = sig;
            this.transaction.addEventListener("complete", () => {
              if (window.pin) window.pin.cachedAt = performance.now();
              else window.initialModel = JSON.parse(raw).modelRevision;
            });
          }
        }
        return put.call(this, raw, ...keys);
      };
    });
    await page.goto(origin);
    await page.waitForFunction(() => !!window.initialModel);
    assert.match(await page.evaluate(() => initialModel), /MiniLM/);
    const note = page.locator('[data-note-id="2026-12-12@3"]');
    await note.focus();
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll(".glassnote"));
      const sample = () => {
        const rects = cards.map(card => card.getBoundingClientRect());
        let pairs = 0, deep = 0;
        for (const [i, a] of rects.entries()) {
          for (let j = 0; j < i; j++) {
            const b = rects[j];
            const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (w <= .2 || h <= .2) continue;
            pairs++;
            if (w * h > .3 * Math.min(a.width * a.height, b.width * b.height)) deep++;
          }
        }
        return { pairs, deep };
      };
      const checkpoints = [100, 250, 500, 1000, 2000, 8000, 16000];
      const start = performance.now();
      const pin = window.pin = { start, last: start, frames: [], overlaps: { initial: sample() } };
      const watch = new MutationObserver(() => { pin.lastMove = performance.now(); });
      for (const card of cards) watch.observe(card, { attributes: true, attributeFilter: ["style"] });
      const frame = () => {
        const now = performance.now();
        pin.frames.push(now - pin.last);
        pin.last = now;
        if (now - start >= checkpoints[0]) pin.overlaps[checkpoints.shift()] = sample();
        if (!pin.cachedAt) return requestAnimationFrame(frame);
        watch.disconnect();
        pin.overlaps.final = sample();
        pin.done = true;
      };
      requestAnimationFrame(frame);
    });
    await page.keyboard.press("p");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !!pin.done, null, { timeout: 30_000 });
    const { start, cachedAt, lastMove, frames, overlaps, transforms } = await page.evaluate(() => ({
      ...pin, transforms: Array.from(document.querySelectorAll(".glassnote"), e => e.style.transform),
    }));
    assert.deepEqual(errors, []);
    assert.equal(transforms.length, size);
    assert.equal(await page.locator(".glassnote.pinned").count(), 1);
    assert.equal(overlaps.initial.pairs, 0);
    assert.equal(overlaps.final.pairs, 0);
    assert(lastMove > start);
    frames.sort((a, b) => a - b);
    return { size, finalMoveMs: Math.round(lastMove - start), cacheMs: Math.round(cachedAt - start),
      frameP95Ms: +frames[Math.ceil(.95 * frames.length) - 1].toFixed(1), worstFrameMs: +frames.at(-1).toFixed(1),
      overlaps, digest: createHash("sha256").update(transforms.join("|")).digest("hex").slice(0, 16) };
  } finally {
    await context.close();
  }
}
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const data = { cpu: cpus()[0].model, chromium: browser.version(), viewport, reduced: !!variant, runs: [] };
  for (const size of sizes.split(",").map(Number)) {
    for (let i = 0; i < +repetitions; i++) {
      const run = await trial(size);
      console.error(JSON.stringify(run));
      data.runs.push(run);
    }
  }
  console.log(JSON.stringify(data, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
