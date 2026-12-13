// node benchmarks/performance/search.mjs dist 3 1000,5000
// Run against an existing production build. Queries use exact text so that
// list navigation can be compared independently of relevance computation.
// Count options after the first Up from rank one to the last match. Key
// times end two animation frames after the selected result or reader mounts.
// Wheel time ends one frame after a row is visible at the destination.
// These renderer measures include frame scheduling and exclude native input.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { cpus } from "node:os";
import { chromium } from "playwright";
import { preview } from "vite";

const [directory = "dist", repetitions = "3", sizes = "1000,5000"] = process.argv.slice(2);
const viewport = { width: 1240, height: 800 };
assert(+repetitions >= 1 && sizes.split(",").every(n => +n >= 200), "Use at least 200 results");
const server = await preview({
  configFile: false, logLevel: "error", build: { outDir: resolve(directory) },
  preview: { host: "127.0.0.1", port: 0 },
});
const origin = new URL(server.resolvedUrls.local[0]).origin;
const round = n => Math.round(n * 10) / 10;
let browser;

async function trial(count) {
  const files = Object.fromEntries(Array.from({ length: count }, (_, i) => [
    "2026-12-01@" + String(i + 1).padStart(6, "0"),
    "Fieldnote " + (i + 1) + (i % 2 ? " · Meeting notes on probability and optimization for the reading group. 研究進度." : " · 산책"),
  ]));
  const ctx = await browser.newContext({
    viewport, reducedMotion: "reduce", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: "lattice-days", value: JSON.stringify(files) },
      { name: "lattice-stars", value: "false" },
    ] }] },
  });
  try {
    const page = await ctx.newPage();
    const errors = [];
    page.setDefaultTimeout(90000);
    page.on("pageerror", e => errors.push(e.message));
    await ctx.route("**/*", r => {
      if (new URL(r.request().url()).origin === origin) return r.continue();
      errors.push("Unexpected external request");
      return r.abort();
    });
    await page.addInitScript(() => {
      window.Worker = class extends Worker {
        constructor(url, options) {
          if (String(url).includes("embeddingWorker")) throw new Error("Use local fallback");
          super(url, options);
        }
      };
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(raw, ...keys) {
        if (this.name === "semantic-cache" && raw.includes('"settledLayout"')) {
          this.transaction.addEventListener("complete", () => { window.cached = true; });
        }
        return put.call(this, raw, ...keys);
      };
      window.track = selector => {
        window.elapsed = undefined;
        document.addEventListener("keydown", () => {
          const start = performance.now();
          const observe = new MutationObserver(() => {
            if (!document.querySelector(selector)) return;
            observe.disconnect();
            requestAnimationFrame(() => requestAnimationFrame(() => { window.elapsed = performance.now() - start; }));
          });
          observe.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
        }, { capture: true, once: true });
      };
    });
    await page.goto(origin);
    await page.waitForFunction(n => window.cached && document.querySelectorAll(".glassnote").length === n &&
      document.querySelector(".space-map[aria-busy=false]"), count);
    await page.keyboard.press("Meta+f");
    await page.getByRole("combobox").fill('"fieldnote"');
    await page.locator('#match-0[aria-selected="true"]').waitFor();
    const selectedAt = n => '#match-' + (n - 1) + '[aria-selected="true"]';
    const measure = async (key, selector) => {
      await page.evaluate(s => window.track(s), selector);
      await page.keyboard.press(key);
      await page.waitForFunction(() => window.elapsed !== undefined);
      return round(await page.evaluate(() => window.elapsed));
    };
    const firstUpMs = await measure("ArrowUp", selectedAt(count));
    const rendered = await page.getByRole("option").count();
    const priorMs = await measure("ArrowUp", selectedAt(count - 1));
    const openMs = await measure("Enter", ".paper-text");
    assert.match(await page.locator(".paper-text").innerText(), new RegExp("Fieldnote " + (count - 1)));
    const backMs = await measure("Meta+[", selectedAt(count - 1));
    assert(await page.locator(selectedAt(count - 1)).evaluate(el => {
      const r = el.getBoundingClientRect(), p = document.querySelector("#semantic-results").getBoundingClientRect();
      return r.top >= p.top - 1 && r.bottom <= p.bottom + 1;
    }));
    await measure("ArrowDown", selectedAt(count));
    const wrapMs = await measure("ArrowDown", selectedAt(1));
    const list = page.getByRole("listbox");
    const pos = await list.boundingBox();
    await page.mouse.move(pos.x + 18, pos.y + 10);
    // Jump by enough rows to go beyond the initial result window. Wait for
    // an actual option at the new location, even after asynchronous scrolling.
    await page.evaluate(() => {
      document.addEventListener("wheel", () => {
        const start = performance.now();
        const list = document.querySelector("#semantic-results");
        const rect = list.getBoundingClientRect();
        const frame = () => {
          const row = document.elementFromPoint(rect.x + 18, rect.y + 15)?.closest('[role="option"]');
          if (list.scrollTop < 6000 || !(Number(row?.getAttribute("aria-posinset")) > 100)) {
            requestAnimationFrame(frame);
            return;
          }
          requestAnimationFrame(() => { window.wheelElapsed = performance.now() - start; });
        };
        requestAnimationFrame(frame);
      }, { passive: true, once: true });
    });
    await page.mouse.wheel(0, 6400);
    await page.waitForFunction(() => window.wheelElapsed !== undefined);
    const wheelMs = round(await page.evaluate(() => window.wheelElapsed));
    assert.deepEqual(errors, []);
    return { firstUpMs, rendered, priorMs, openMs, backMs, wrapMs, wheelMs };
  } finally { await ctx.close(); }
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const results = {};
  for (const count of sizes.split(",").map(Number)) {
    const runs = [];
    for (let i = 0; i < +repetitions; i++) {
      const run = await trial(count);
      runs.push(run);
      console.error(count, JSON.stringify(run));
    }
    const medians = Object.fromEntries(Object.keys(runs[0]).map(key => {
      const scores = runs.map(r => r[key]).sort((a, b) => a - b);
      return [key, round((scores[Math.floor(scores.length / 2)] + scores[Math.floor((scores.length - 1) / 2)]) / 2)];
    }));
    results[count] = { medians, runs };
  }
  console.log(JSON.stringify({ cpu: cpus()[0].model, chromium: browser.version(), viewport, reducedMotion: true, backend: "fallback", query: "exact", results }, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
