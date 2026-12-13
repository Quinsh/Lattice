// Run against a production build, never an existing browser or Tauri profile.
import assert from "node:assert/strict";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { cpus, platform, release } from "node:os";
import { extname, join, resolve } from "node:path";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const [directory = "dist", repetitions = "5", sizes = "10,100,250"] = process.argv.slice(2);
const root = resolve(directory);
assert(existsSync(join(root, "index.html")) && existsSync(join(root, "assets")), "Build with npm run build first");
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const file = join(root, path);
  if (!/^(index\.html|(assets|models|ort)\/)/.test(path) || !statSync(file, {throwIfNoEntry: false})?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    "Content-Type": types[extname(file)] || "application/octet-stream",
    "Cache-Control": path === "index.html" ? "no-store" : "public, max-age=3600",
    "Content-Security-Policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self'",
  });
  createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const viewport = { width: 1240, height: 800 };
const prompts = [
  "- [ ] Book the train to Boston and confirm a seat by the window",
  "Review a proof of conditional expectation for the probability seminar",
  "Research idea\n\nCan we find stable partitions of weighted graphs?",
  "Portfolio risk and the covariance of returns",
  "Discuss local search indexing and incremental updates during code review",
  "여행 계획\n서울에서 출발하는 기차표를 예약하기",
  "水彩課\n下週帶畫筆和顏料。",
  "- [x] Schedule the monthly reading group",
  "Compare assignment and transportation problems for the optimization course",
  "Dinner with friends after the concert",
];
function corpus(size) {
  return Object.fromEntries(Array.from({length: size}, (_, i) => [
    "2026-12-01@" + (i + 1).toString(16).padStart(8, "0"),
    prompts[i % prompts.length] + " · " + (i + 1),
  ]));
}

function observe({size, query, newText}) {
  const times = window.times = { embeddingInputs: 0 };
  // The cache is in a separate async store. Count actual inference requests
  // to ensure a reload did not race the final write and rebuild the index.
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (msg, ...args) {
    if (msg?.type === "embedBatch") times.embeddingInputs += msg.texts.length;
    return post.call(this, msg, ...args);
  };
  const mark = (name) => { times[name] ??= performance.now(); };
  const observe = new MutationObserver(() => {
    if (!times.capture && document.querySelector(".capture:enabled")) mark("capture");
    if (!times.cards && document.querySelectorAll("[data-note-id]").length >= size) mark("cards");
    if (times.search && !times.results && document.querySelector('[role="option"]') &&
        document.querySelector('[role="combobox"]')?.value === query) mark("results");
    if (times.save && !times.closed && !document.querySelector(".paper-backdrop[open]")) mark("closed");
    if (times.save && !times.updated && document.querySelectorAll("[data-note-id]").length > size) {
      if ([...document.querySelectorAll("[data-note-id]")].some(e => e.textContent.includes(newText))) mark("updated");
    }
  });
  observe.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "open"] });
  document.addEventListener("click", e => { if (e.target.closest(".capture")) mark("open"); }, true);
  document.addEventListener("focusin", e => { if (e.target.matches("textarea")) mark("focused"); }, true);
  document.addEventListener("input", e => { if (e.target.value === query) mark("search"); }, true);
  document.addEventListener("keydown", e => {
    if (e.key === "Enter" && e.shiftKey && e.target.matches("textarea")) mark("save");
  }, true);
}

const ms = n => Math.round(n * 10) / 10;
const query = "train tickets";
const newText = "Pick up coffee beans after lunch";
let version;
async function trial(size) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  version = browser.version();
  try {
    const page = await browser.newPage({ viewport, reducedMotion: "no-preference", serviceWorkers: "block",
      storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: "lattice-days", value: JSON.stringify(corpus(size)) }] }] } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", q => { if (new URL(q.url()).origin !== origin) errors.push("Nonlocal request"); });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
    await page.addInitScript(observe, {size, query, newText});
    await page.goto(origin);
    await page.waitForFunction(() => times.cards && times.capture);
    const cold = await page.evaluate(() => times);
    // Require a complete neural cache to be committed to IndexedDB before reloading.
    // Poll the resolved Boolean. Passing an async predicate to waitForFunction
    // can accept a truthy Promise even when the database is still empty.
    const committed = () => page.evaluate(async size => {
      const dbs = await indexedDB.databases();
      if (!dbs.some(d => d.name === "lattice-cache")) return false;
      return new Promise(resolve => {
        const request = indexedDB.open("lattice-cache");
        request.onsuccess = () => {
          const db = request.result;
          const data = db.transaction("semantic-cache").objectStore("semantic-cache").getAll();
          data.onsuccess = () => resolve(data.result.some(raw => {
            const c = JSON.parse(raw);
            return c.modelRevision.includes("MiniLM") && Object.keys(c.entries).length === size;
          }));
          db.close();
        };
      });
    }, size);
    const deadline = Date.now() + 10_000;
    while (!await committed()) {
      assert(Date.now() < deadline, "No complete neural cache in IndexedDB");
      await page.waitForTimeout(80);
    }
    assert(cold.embeddingInputs >= size, "Fresh run skipped inference");
    await page.reload();
    await page.waitForFunction(() => times.cards && times.capture);
    await page.waitForTimeout(300);
    // Cached cards can precede model initialization. Sample idle after the
    // model is available and assert all document vectors were reused.
    await page.waitForFunction(() => !document.querySelector(".savefeedback")?.textContent.includes("Starting local search"));
    assert.equal(await page.evaluate(() => times.embeddingInputs), 0, "Warm run repeated inference");
    const idleStart = await metrics();
    await page.waitForTimeout(600);
    const idleEnd = await metrics();
    const start = await page.evaluate(() => {
      for (let y = 120; y < 650; y += 30) for (let x = 60; x < 500; x += 30) {
        const element = document.elementFromPoint(x, y);
        if (element?.closest(".plane") && !element.closest("button")) return {x,y};
      }
      throw new Error("No blank area available");
    });
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.evaluate(() => {
      const frames = window.framesDuringPan = [];
      function frame(time) { frames.push(time); window.handle = requestAnimationFrame(frame); }
      frame(performance.now());
      window.beforePan = document.querySelector(".space-content").style.transform;
    });
    const panStart = await metrics();
    await page.mouse.move(start.x + 240, start.y + 60, {steps: 45});
    await page.mouse.up();
    const panEnd = await metrics();
    const gaps = await page.evaluate(() => {
      cancelAnimationFrame(window.handle);
      if (window.beforePan === document.querySelector(".space-content").style.transform) throw new Error("Pan failed");
      return window.framesDuringPan.slice(2).map((t, i) => t - window.framesDuringPan[i+1]).sort((a,b) => a-b);
    });
    assert(gaps.length > 15);
    await page.keyboard.press("Meta+f");
    await page.getByRole("combobox").fill(query);
    await page.waitForFunction(() => times.results);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(700); // allow search camera to return
    await page.locator(".capture").click();
    await page.locator("textarea").fill(newText);
    await page.keyboard.press("Shift+Enter");
    await page.waitForFunction(() => times.updated && times.closed);
    const t = await page.evaluate(() => times);
    assert(await page.evaluate(s => Object.values(JSON.parse(localStorage.getItem("lattice-days"))).includes(s), newText));
    assert.deepEqual(errors, []);
    return {
      freshCaptureMs: ms(cold.capture), freshCardsMs: ms(cold.cards),
      warmCaptureMs: ms(t.capture), warmCardsMs: ms(t.cards),
      openToFocusMs: ms(t.focused - t.open), saveToCloseMs: ms(t.closed - t.save),
      saveToCardMs: ms(t.updated - t.save), searchMs: ms(t.results - t.search),
      panP95FrameMs: ms(gaps[Math.ceil(gaps.length * .95) - 1]),
      panTaskMs: ms((panEnd.TaskDuration - panStart.TaskDuration) * 1000),
      idleTaskMsPerSec: ms(1000 * (idleEnd.TaskDuration - idleStart.TaskDuration) / (idleEnd.Timestamp - idleStart.Timestamp)),
      warmJsHeapMiB: ms(idleEnd.JSHeapUsedSize / 1048576),
    };
  } finally {
    await browser.close();
  }
}
const results = {};
try {
  for (const size of sizes.split(",").map(Number)) {
    const runs = [];
    for (let i = 0; i < Number(repetitions); i++) {
      const stats = await trial(size);
      console.error(size, i + 1, JSON.stringify(stats));
      runs.push(stats);
    }
    const median = Object.fromEntries(Object.keys(runs[0]).map(k => {
      const values = runs.map(r => r[k]).sort((a,b) => a-b);
      return [k, ms((values[Math.floor((runs.length - 1)/2)] + values[Math.floor(runs.length/2)]) / 2)];
    }));
    results[size] = { median, runs };
  }
  console.log(JSON.stringify({cpu: cpus()[0].model, os: platform() + " " + release(), node: process.version,
    chromium: version, viewport, results}, null, 2));
} finally {
  server.close();
}
