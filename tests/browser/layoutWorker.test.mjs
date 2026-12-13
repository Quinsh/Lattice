import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

let server, origin, browser;
before(async () => {
  server = await preview({ configFile: false, logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
  origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const size = 305;
const ids = Array.from({ length: size }, (_, i) => "2026-12-01@" + (i + 1).toString(16));
const files = Object.fromEntries(ids.map((id, i) => [id, "# Seminar " + i + "\n\n" +
  (i % 2 ? "Transition probabilities." : "Partitioning a graph.") + " See [[Seminar " + (i % 2) + "]]"]));
const notes = Object.fromEntries(ids.map((id, i) => [id, {
  id, date: "2026-12-01", pinned: i < 2, captureOrder: i + 1, createdAt: 1, updatedAt: 1,
  ...(i < 2 ? { x: i ? -1800.1 : 1800.3, y: 0 } : {}),
}]));
const layout = { version: 1, notes, nextCaptureOrder: size + 1 };

async function large(t, mode = "normal") {
  const context = await browser.newContext({
    viewport: { width: 850, height: 560 }, reducedMotion: "reduce", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: "lattice-days", value: JSON.stringify(files) },
      { name: "lattice-layout:", value: JSON.stringify(layout) },
    ] }] },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("Nonlocal request");
    return route.abort();
  });
  t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
  await page.addInitScript(mode => {
    const Real = window.Worker;
    window.jobs = [];
    window.published = 0;
    window.cacheWrites = 0;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "semantic-cache") window.cacheWrites++;
      return put.apply(this, args);
    };
    window.Worker = class {
      constructor(url, options) {
        if (mode === "blocked" || !String(url).includes("layoutWorker")) throw new Error("Local fallback");
        jobs.push(this);
        this.worker = new Real(url, options);
        this.worker.onmessage = e => {
          this.deliver = () => { window.published++; this.onmessage(e); };
          if (mode === "invalid") this.onmessage({ data: [{ id: "unrelated" }] });
          else if (mode !== "hold") this.deliver();
        };
        this.worker.onerror = e => this.onerror(e);
      }
      postMessage(job) {
        this.size = job.nodes.length;
        this.leaked = JSON.stringify(job).includes("Seminar");
        this.worker.postMessage(job);
      }
      terminate() {
        this.terminated = true;
        this.worker.terminate();
      }
    };
  }, mode);
  await page.goto(origin);
  await page.locator(".capture:enabled").waitFor();
  const cards = page.locator(".glassnote");
  const ready = async (n = size) => {
    await page.waitForFunction(count => document.querySelectorAll(".glassnote").length === count &&
      !document.querySelector(".space-map[aria-busy=true]"), n);
    assert(await cards.first().isVisible());
    return cards.evaluateAll(nodes => nodes.map(el => el.style.transform));
  };
  return { page, cards, ready };
}

it("matches the stepped fallback, recovers from a bad worker response and coalesces cache writes", async t => {
  const actual = await large(t);
  const geometry = await actual.ready();
  assert.equal(await actual.page.evaluate(() => published), 1);
  assert(await actual.page.evaluate(() => jobs[0].terminated && !jobs[0].leaked));
  await actual.page.waitForFunction(() => cacheWrites > 0);
  assert.equal(await actual.page.evaluate(() => cacheWrites), 1);
  assert.deepEqual(await (await large(t, "blocked")).ready(), geometry);
  assert.deepEqual(await (await large(t, "invalid")).ready(), geometry);
  const undo = actual.page.getByRole("button", { name: "Undo", exact: true });
  await actual.page.getByRole("button", { name: "Auto place", exact: true }).click();
  await undo.waitFor();
  assert(await actual.page.evaluate(() => jobs.every(job => !job.leaked)));
  await undo.click();
  await actual.page.waitForFunction(() => JSON.parse(localStorage.getItem("lattice-layout:")).notes["2026-12-01@1"].x === 1800.3);
  await actual.page.waitForFunction(() => jobs.every(job => job.terminated));
  assert.equal((await actual.ready())[0], geometry[0]);
});

it("keeps capture usable, cancels superseded initial results and preserves all cards", async t => {
  const { page, ready, cards } = await large(t, "hold");
  await page.waitForFunction(() => !!jobs[0]?.deliver);
  assert.equal(await cards.first().isVisible(), false);
  assert(await page.getByRole("button", { name: "Auto place", exact: true }).isDisabled());
  await page.keyboard.press("Meta+,");
  assert(await page.getByLabel("Floating note distance").isDisabled());
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+n");
  await page.locator("textarea").fill("One more probability seminar");
  await page.keyboard.press("Shift+Enter");
  await page.waitForFunction(n => jobs[0].terminated && jobs.at(-1).size === n && !!jobs.at(-1).deliver, size + 1);
  await page.evaluate(() => jobs[0].deliver());
  assert.equal(await cards.first().isVisible(), false);
  await page.evaluate(() => jobs.at(-1).deliver());
  const positions = await ready(size + 1);
  assert.equal(new Set(positions).size, size + 1);
  assert(await cards.filter({ hasText: "One more probability seminar" }).isVisible());
  assert(await page.evaluate(() => jobs.every(job => job.terminated)));
});

it("does not apply a completed layout to a different Space", async t => {
  const { page, cards } = await large(t, "hold");
  await page.waitForFunction(() => !!jobs[0]?.deliver);
  await page.locator(".space-picker").click();
  await page.getByLabel("New Space name").fill("Separate");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.locator(".space-picker").filter({ hasText: "Separate" }).waitFor();
  await page.waitForFunction(() => jobs[0].terminated);
  await page.evaluate(() => jobs[0].deliver());
  await page.getByText("Your first note starts here").waitFor();
  assert.equal(await cards.count(), 0);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("lattice-days"))), files);
});

it("ignores a late animation target after a second keyboard pin", async t => {
  const { page, cards, ready } = await large(t, "hold");
  await page.waitForFunction(() => !!jobs[0]?.deliver);
  await page.evaluate(() => jobs[0].deliver());
  const before = await ready();
  await page.waitForFunction(() => cacheWrites > 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const toggle = async i => {
    await cards.nth(i).focus();
    await page.keyboard.press("p");
    await page.keyboard.press("Escape");
  };
  await toggle(8);
  await page.waitForFunction(() => !!jobs[1]?.deliver);
  await toggle(11);
  await page.waitForFunction(() => jobs[1].terminated && !!jobs[2]?.deliver);
  // A browser can already have queued a reply when we terminate the worker.
  await page.evaluate(() => jobs[1].deliver());
  await page.waitForTimeout(550);
  assert.deepEqual(await ready(), before);
  await page.evaluate(() => { window.cacheWrites = 0; jobs[2].deliver(); });
  await page.waitForFunction(() => cacheWrites > 0);
  const after = await ready();
  assert.notDeepEqual(after, before);
  for (const i of [0, 1, 8, 11]) assert.equal(after[i], before[i]);
  assert.equal(await page.locator(".glassnote.pinned").count(), 4);
  await page.reload();
  assert.deepEqual(await ready(), after);
});
