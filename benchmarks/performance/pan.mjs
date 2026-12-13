// node benchmarks/performance/pan.mjs dist 3 1000 [--compare|--drag|--drag-reduced]
// Measure a settled map in an isolated browser. --compare alternates the built
// viewport and a boxless wrapper in the same build, preserving the star layer.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";

const [directory = "dist", repetitions = "3", count = "1000", mode] = process.argv.slice(2);
const runs = Number(repetitions), size = Number(count);
assert(Number.isSafeInteger(runs) && runs > 0 && Number.isSafeInteger(size) && size > 0);
const comparison = mode === "--compare";
const dragging = mode === "--drag" || mode === "--drag-reduced";
assert(!mode || comparison || dragging);
const outDir = resolve(directory);
assert(existsSync(resolve(outDir, "index.html")), "Build Lattice first");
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
const files = Object.fromEntries(Array.from({ length: size }, (_, i) => [
  "2026-12-01@" + (i + 1).toString(16).padStart(8, "0"),
  prompts[i % prompts.length] + " · " + (i + 1),
]));
const round = n => Math.round(n * 10) / 10;
function median(samples) {
  return Object.fromEntries(Object.keys(samples[0]).map(key => {
    const values = samples.map(trial => trial[key]).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return [key, round((values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2)];
  }));
}

async function pan(page, metrics, boxless) {
  const override = boxless && await page.addStyleTag({
    content: ".space-viewport { display: contents; contain: none; overflow: visible }",
  });
  await page.getByRole("button", { name: "Fit all notes" }).click();
  await page.waitForTimeout(250); // settle initial cache write and any layer change
  const start = await page.evaluate(() => {
    const transform = document.querySelector(".space-content").style.transform;
    for (let y = 120; y < 650; y += 30) for (let x = 60; x < 500; x += 30) {
      const el = document.elementFromPoint(x, y);
      if (el?.closest(".plane") && !el.closest("button")) return { x, y, transform };
    }
    throw Error("No blank area for panning");
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.evaluate(() => {
    window.samples = [];
    const tick = t => { window.samples.push(t); window.panFrame = requestAnimationFrame(tick); };
    window.panFrame = requestAnimationFrame(tick);
  });
  const before = await metrics();
  await page.mouse.move(start.x + 240, start.y + 60, { steps: 45 });
  await page.mouse.up();
  const after = await metrics();
  const gaps = await page.evaluate(transform => {
    cancelAnimationFrame(window.panFrame);
    if (transform === document.querySelector(".space-content").style.transform) throw Error("Pan failed");
    return window.samples.slice(1).map((t, i) => t - window.samples[i]).sort((a, b) => a - b);
  }, start.transform);
  assert(gaps.length > 15, "Insufficient animation frames");
  if (override) await override.evaluate(el => el.remove());
  return {
    elapsedMs: round((after.Timestamp - before.Timestamp) * 1000),
    rendererTaskMs: round((after.TaskDuration - before.TaskDuration) * 1000),
    p95FrameGapMs: round(gaps[Math.ceil(gaps.length * 0.95) - 1]),
  };
}

async function drag(page, metrics) {
  const start = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll(".glassnote"), el => {
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      return { x, y, id: el.dataset.noteId, distance: Math.hypot(x - 620, y - 395) };
    });
    return cards.sort((a, b) => a.distance - b.distance).find(({ x, y, id }) =>
      document.elementFromPoint(x, y)?.closest(".glassnote")?.dataset.noteId === id);
  });
  assert(start, "No visible card");
  await page.mouse.move(start.x, start.y);
  await page.waitForTimeout(250);
  await page.mouse.down();
  await page.evaluate(() => {
    const times = window.samples = [];
    const tick = t => { times.push(t); window.dragFrame = requestAnimationFrame(tick); };
    window.dragFrame = requestAnimationFrame(tick);
  });
  const before = await metrics();
  await page.mouse.move(start.x + 150, start.y + 50, { steps: 30 });
  // Include the same short hold with the button down in both versions.
  await page.waitForTimeout(120);
  const { dx, dy, gaps } = await page.evaluate(({ x, y }) => {
    cancelAnimationFrame(window.dragFrame);
    const r = document.querySelector(".dragging").getBoundingClientRect();
    return { dx: r.x + r.width / 2 - x, dy: r.y + r.height / 2 - y,
      gaps: samples.slice(1).map((t, i) => t - samples[i]).sort((a, b) => a - b) };
  }, start);
  const after = await metrics();
  const offset = Math.hypot(dx - 150, dy - 50);
  assert(offset < 2 && gaps.length > 10, "Lost the dragged card or too few frames");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.waitForTimeout(180);
  assert.equal(await page.locator(".glassnote.pinned, .glassnote.dragging").count(), 0);
  return { elapsedMs: round((after.Timestamp - before.Timestamp) * 1000),
    rendererTaskMs: round((after.TaskDuration - before.TaskDuration) * 1000),
    p95FrameGapMs: round(gaps[Math.ceil(gaps.length * .95) - 1]), pointerOffsetPx: round(offset) };
}

const server = await preview({
  configFile: false, logLevel: "error", build: { outDir },
  preview: { host: "127.0.0.1", port: 0 },
});
let browser;
try {
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({
    viewport, reducedMotion: mode === "--drag-reduced" ? "reduce" : "no-preference", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: "lattice-days", value: JSON.stringify(files) },
    ] }] },
  });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.context().route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("Nonlocal request");
    return route.abort();
  });
  // Isolate painting from model loading, using the built-in lexical backend.
  await page.addInitScript(() => { window.Worker = undefined; });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const metrics = async () => Object.fromEntries(
    (await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]),
  );
  await page.goto(origin);
  await page.waitForFunction(n => !document.querySelector(".space-map[aria-busy=true]") &&
    document.querySelectorAll("[data-note-id]").length === n, size);
  if (dragging) await page.waitForTimeout(600);
  if (comparison) {
    const contained = await page.evaluate(() => {
      const wrapper = document.querySelector(".space-content")?.parentElement;
      return wrapper?.matches(".space-viewport") && getComputedStyle(wrapper).contain.includes("paint");
    });
    assert(contained, "--compare requires the paint-contained viewport");
  }
  const results = { built: [], ...(comparison ? { boxless: [] } : {}) };
  for (let i = 0; i < runs; i++) {
    const order = Object.keys(results);
    if (i % 2) order.reverse();
    for (const variant of order) results[variant].push(dragging
      ? await drag(page, metrics)
      : await pan(page, metrics, variant === "boxless"));
  }
  assert.deepEqual(errors, []);
  const medians = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, median(v)]));
  console.log(JSON.stringify({ cpu: cpus()[0].model, chromium: browser.version(), viewport,
    size, backend: "fallback", mode, pointerMoves: dragging ? 30 : 45, medians, results }, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
