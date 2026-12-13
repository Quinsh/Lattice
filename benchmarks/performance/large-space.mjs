// Exercise the local fallback without disabling the independent layout worker.
// Measure a settled, visible map. Counting hidden DOM buttons would stop early.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";

const [directory = "dist", repetitions = "3", sizes = "500,1000,5000", variant] = process.argv.slice(2);
assert(!variant || variant === "--no-worker" || variant === "--commands");
const prompts = [
  "# Random walks\n\nHow often does the walker return to the origin?\n\nSee [[Markov chains]] for the seminar.",
  "# Markov chains\n\nLong-run behavior and transition probabilities.\n\n- [ ] Draw a transition diagram\n- [x] Review the recurrence proof",
  "- [ ] Reserve the seminar room for Friday", "서울 여행\n북촌에서 아침 산책",
  "臺北散步\n傍晚到河邊看夕陽。", "Winter light on the river\nTry a longer exposure after sunset.",
  "- [x] Pick up the film scans", "# Reading group\n\nDiscuss random walks and stopping times next week.",
  "Coffee with Mina at 10\nBring the photos from Seoul.",
];
const viewport = { width: 1240, height: 800 };
const server = await preview({ configFile: false, logLevel: "error", build: { outDir: resolve(directory) },
  preview: { host: "127.0.0.1", port: 0 } });
const origin = new URL(server.resolvedUrls.local[0]).origin;
let browser;

// After the save and derived cache are complete, time commands from the
// input event to the corresponding DOM mutation. Excludes physical paint.
async function tryCommands(page) {
  await page.evaluate(() => {
    window.probe = (selector, hide) => {
      let start;
      window.commandMs = undefined;
      const begin = () => {
        document.removeEventListener("keydown", begin, true);
        document.removeEventListener("click", begin, true);
        start = performance.now();
      };
      document.addEventListener("keydown", begin, true);
      document.addEventListener("click", begin, true);
      const watch = new MutationObserver(() => {
        if (!start || Boolean(document.querySelector(selector)) === hide) return;
        watch.disconnect();
        window.commandMs = +(performance.now() - start).toFixed(1);
      });
      watch.observe(document.body, { subtree: true, childList: true });
    };
  });
  async function command(selector, key, hide = false) {
    await page.evaluate(args => window.probe(...args), [selector, hide]);
    if (key) await page.keyboard.press(key);
    else await page.locator(".glassnote").first().evaluate(el => el.click());
    await page.waitForFunction(() => window.commandMs !== undefined);
    await page.waitForTimeout(100);
    return page.evaluate(() => window.commandMs);
  }
  return {
    openNewMs: await command("textarea", "Meta+n"),
    closeNewMs: await command("textarea", "Escape", true),
    openReaderMs: await command(".paper-text"),
    closeReaderMs: await command(".paper-text", "Escape", true),
    openFindMs: await command('[role="combobox"]', "Meta+f"),
    closeFindMs: await command('[role="combobox"]', "Escape", true),
  };
}

async function trial(size) {
  const files = Object.fromEntries(Array.from({ length: size }, (_, i) => [
    "2026-12-01@" + (i + 1).toString(16).padStart(8, "0"), prompts[i % prompts.length] + " · " + i,
  ]));
  const context = await browser.newContext({
    viewport, reducedMotion: "reduce", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: "lattice-days", value: JSON.stringify(files) },
    ] }] },
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await context.route("**/*", route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      errors.push("Nonlocal request");
      return route.abort();
    });
    await page.addInitScript(({ size, variant }) => {
      let id = 0;
      // A note ID is a deterministic input to placement in a tie.
      crypto.randomUUID = () => "00000000-0000-4000-8000-" + (++id).toString(16).padStart(12, "0");
      window.layoutReplies = 0;
      window.Worker = class extends Worker {
        constructor(url, options) {
          if (variant === "--no-worker" || String(url).includes("embeddingWorker")) throw new Error("Use local fallback");
          super(url, options);
          this.addEventListener("message", () => window.layoutReplies++);
        }
      };
      window.setup = (count, start) => {
        const stats = window.stats = { longestTaskMs: 0 };
        const observer = new PerformanceObserver(batch => {
          for (const item of batch.getEntries()) if (item.startTime >= start) {
            stats.longestTaskMs = Math.max(stats.longestTaskMs, Math.round(item.duration));
          }
        });
        observer.observe({ type: "longtask" });
        window.stopTiming = () => observer.disconnect();
        const when = () => Math.round(performance.now() - start);
        const watch = new MutationObserver(() => {
          if (!stats.captureMs && document.querySelector(".capture:enabled")) stats.captureMs = when();
          if (document.querySelector(".space-map[aria-busy=true]")) return;
          if (document.querySelectorAll(".glassnote").length !== count) return;
          watch.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => { stats.visibleMs = when(); }));
        });
        watch.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-busy"] });
        window.committed = () => { stats.cacheMs = when(); };
      };
      let lastLayout;
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (raw, ...keys) {
        const layout = this.name === "semantic-cache" && raw.match(/"settledLayout":"([^"]+)"/)?.[1];
        if (layout && layout !== lastLayout) {
          lastLayout = layout;
          this.transaction.addEventListener("complete", window.committed);
        }
        return put.call(this, raw, ...keys);
      };
      window.setup(size, 0);
    }, { size, variant });
    const result = async count => {
      await page.waitForFunction(() => stats.cacheMs && stats.visibleMs);
      await page.waitForTimeout(100);
      const { stats, positions } = await page.evaluate(() => {
        window.stopTiming();
        return { stats, positions: Array.from(document.querySelectorAll(".glassnote"), el => el.style.transform) };
      });
      assert.equal(positions.length, count);
      assert(positions.every(Boolean));
      return { ...stats, digest: createHash("sha256").update(positions.join("|")).digest("hex").slice(0, 16) };
    };
    await page.goto(origin);
    const cold = await result(size);
    await page.keyboard.press("Meta+n");
    await page.locator("textarea").fill("One additional note");
    await page.evaluate(n => window.setup(n, performance.now()), size + 1);
    await page.keyboard.press("Shift+Enter");
    const save = await result(size + 1);
    const replies = await page.evaluate(() => layoutReplies);
    const commands = variant === "--commands" ? await tryCommands(page) : {};
    assert.deepEqual(errors, []);
    return { ...commands, captureMs: cold.captureMs, coldVisibleMs: cold.visibleMs, coldCacheMs: cold.cacheMs,
      coldLongestMs: cold.longestTaskMs, saveVisibleMs: save.visibleMs, saveCacheMs: save.cacheMs,
      saveLongestMs: save.longestTaskMs, replies, initialGeometry: cold.digest, finalGeometry: save.digest };
  } finally { await context.close(); }
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const measurements = {};
  for (const size of sizes.split(",").map(Number)) {
    const runs = [];
    for (let i = 0; i < +repetitions; i++) {
      const result = await trial(size);
      runs.push(result);
      console.error(size, JSON.stringify(result));
    }
    const medians = Object.fromEntries(Object.entries(runs[0]).filter(([, v]) => typeof v === "number").map(([key]) => {
      const sorted = runs.map(r => r[key]).sort((a, b) => a - b);
      return [key, (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2];
    }));
    measurements[size] = { medians, runs };
  }
  console.log(JSON.stringify({ cpu: cpus()[0].model, chromium: browser.version(), viewport, backend: "fallback",
    disableWorkers: variant === "--no-worker", measurements }, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
