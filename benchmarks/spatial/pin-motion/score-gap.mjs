// Controlled embeddings isolate the full-precision choice from model quality.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";

const server = await preview({ configFile: false, logLevel: "error", build: { outDir: process.argv[2] ?? "dist" },
  preview: { host: "127.0.0.1", port: 0 } });
const origin = new URL(server.resolvedUrls.local[0]).origin;

function control() {
  const Worker = window.Worker;
  window.Worker = class {
    constructor(url, options) {
      if (String(url).includes("layoutWorker")) return new Worker(url, options);
    }
    postMessage({ type, id, modelId, texts }) {
      if (type === "init") return this.onmessage({ data: { type: "ready", modelId } });
      const vectors = texts.map(text => {
        const v = Array(384).fill(0);
        const pin = ["west", "east", "north"].indexOf(text);
        if (pin >= 0) v[pin] = 1;
        else {
          const i = Number(text.slice(1));
          v[0] = v[1] = .6;
          v[i % 2] += 1e-12;
          v[3 + i] = Math.sqrt(1 - v[0] ** 2 - v[1] ** 2);
        }
        return v;
      });
      this.onmessage({ data: { type: "result", id, vectors } });
    }
    terminate() {}
  };
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    if (this.name === "semantic-cache") this.transaction.addEventListener("complete", () => {
      window.settled = JSON.parse(args[0]).settledLayout;
    });
    return put.apply(this, args);
  };
}

async function run(browser, count, reducedMotion) {
  const date = "2026-12-01", id = i => date + "@" + (i + 1);
  const texts = ["west", "north", "east", ...Array.from({ length: count }, (_, i) => "c" + i)];
  const notes = {}, files = {};
  texts.forEach((text, i) => {
    files[id(i)] = text;
    notes[id(i)] = { id: id(i), date, captureOrder: i + 1, createdAt: 1, updatedAt: 1,
      pinned: i < 2, ...(i < 2 && { x: i ? 0 : -1600, y: i ? 900 : 0 }) };
  });
  const page = await browser.newPage({ viewport: { width: 850, height: 560 }, reducedMotion, serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: "lattice-days", value: JSON.stringify(files) },
      { name: "lattice-layout:", value: JSON.stringify({ version: 1, nextCaptureOrder: texts.length + 1, notes }) },
      { name: "lattice-stars", value: "false" },
    ] }] } });
  page.setDefaultTimeout(10000);
  await page.context().route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
  await page.addInitScript(control);
  const east = page.locator('[data-note-id="' + id(2) + '"]');
  const positions = () => page.locator(".glassnote").evaluateAll(cards =>
    cards.map(el => el.style.transform.match(/-?[\d.]+/g).slice(0, 2).map(Number)));
  let signature;
  const check = async split => {
    await page.waitForFunction(prev => window.settled && window.settled !== prev, signature);
    signature = await page.evaluate(() => window.settled);
    const points = await positions();
    assert.equal(points.length, count + 3);
    assert.equal(await page.locator(".glassnote.pinned").count(), split ? 3 : 2);
    for (const [i, [x, y]] of points.slice(3).entries()) {
      const d = j => Math.hypot(x - points[j][0], y - points[j][1]);
      const winner = split && i % 2 ? 2 : 0;
      for (const pin of split ? [0, 1, 2] : [0, 1]) {
        if (pin !== winner) assert(d(winner) < d(pin), "Misplaced c" + i + " with " + count + " followers");
      }
    }
    return points;
  };
  try {
    await page.goto(origin);
    await check(false);
    for (const first of [true, false]) {
      const r = await east.boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(first ? 730 : x - 6, first ? 338 : y, { steps: 6 });
      await page.mouse.up();
      await check(true);
    }
    const moved = await positions();
    await page.reload();
    await page.locator(".auto-place-button:enabled").waitFor();
    assert.deepEqual(await positions(), moved);
    await east.focus();
    await page.keyboard.press("p");
    await check(false);
  } finally { await page.context().close(); }
}

let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  for (const count of [8, 30, 132]) for (const mode of ["reduce", "no-preference"]) {
    await run(browser, count, mode);
    console.log("Passed", count, "followers", mode);
  }
} finally { await browser?.close(); await server.close(); }
