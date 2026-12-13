// Compare two production builds by running this file once per dist directory.
import assert from "node:assert/strict";
import { isDeepStrictEqual as equal } from "node:util";
import { chromium } from "playwright";
import { preview } from "vite";

const server = await preview({ configFile: false, logLevel: "error", build: { outDir: process.argv[2] ?? "dist" },
  preview: { host: "127.0.0.1", port: 0 } });
const origin = new URL(server.resolvedUrls.local[0]).origin;
const day = "2026-12-01", id = i => day + "@" + (i + 1);
const cases = [
  ...[21, 55, 116, 168, 315].map(count => ({ name: "nudge", count })),
  { name: "hidden", count: 55 }, { name: "spacing", count: 55 },
  { name: "detour", count: 55 }, { name: "diagonal", count: 55, dx: 87, dy: -63 },
  { name: "contact", count: 21, dx: 155, dy: -30 },
];

function fixture({ name, count }) {
  const texts = [
    "# West orchard", "# East gate", "- [ ] Meet on the ferry", "[[West orchard]] pruning",
    "[[East gate]] tickets", "[[West orchard]] plans", "[[East gate]] museum visit",
    "[[West orchard]] cider", "[[East gate]] bus timetable", "[[East gate]] exact stop",
    "[[West orchard]] lunch", "Publishing trades", "Views on music",
    ...Array.from({ length: count - 13 }, (_, i) => (i % 4 ? "" : "- [ ] ") + "Topic " + (i + 1) +
      (i % 3 ? " [[West orchard]]" : " [[East gate]]") + (i % 5 ? " notes" : " notes and meeting agenda")),
  ];
  const span = count === 315 ? 3200 : 1200;
  const pins = name === "contact" ? [[-330,-15],[330,0],[5,95]] : [[-span,-15],[span,0],[25,195]];
  const notes = Object.fromEntries(texts.map((_, i) => [id(i), {
    id: id(i), date: day, captureOrder: i + 1, createdAt: 1, updatedAt: 1, legacyLineHash: "cbf29ce484222325",
    pinned: !!pins[i], ...(pins[i] && { x: pins[i][0], y: pins[i][1] }),
  }]));
  const seed = {
    "lattice-days": JSON.stringify(Object.fromEntries(texts.map((t, i) => [id(i), t]))),
    "lattice-layout:": JSON.stringify({ version: 1, nextCaptureOrder: count + 1, notes }),
    "lattice-stars": "false",
  };
  if (name === "spacing") seed["lattice-physics-settings"] = JSON.stringify({ nodeDistance: 1.45, kingDistance: 1 });
  return { texts, localStorage: Object.entries(seed).map(([name, value]) => ({ name, value })) };
}

// Read committed cache entries and compare every rendered position in map coordinates.
async function snapshot(page, count, prior) {
  await page.locator(".auto-place-button:enabled").waitFor();
  await page.waitForFunction(n => document.querySelectorAll(".glassnote").length === n, count);
  return page.evaluate(async prior => {
    const cache = await window.readCache(prior);
    const notes = JSON.parse(localStorage.getItem("lattice-layout:")).notes;
    const points = [], rects = [];
    let mismatches = 0, overlaps = 0;
    for (const el of document.querySelectorAll(".glassnote")) {
      const [x, y] = el.style.transform.match(/-?[\d.]+/g).map(Number);
      const key = el.dataset.noteId, n = notes[key];
      const pos = n.pinned ? n : cache.entries[key].autoPosition;
      if (!pos || Math.hypot((x - 425) / 2 - pos.x, (280 - y) / 2 - pos.y) > .001) mismatches++;
      const r = el.getBoundingClientRect();
      for (const b of rects) if (Math.min(r.right, b.right) > Math.max(r.left, b.left) + .01 &&
        Math.min(r.bottom, b.bottom) > Math.max(r.top, b.top) + .01) overlaps++;
      rects.push(r);
      points.push([x, y]);
    }
    return { points, overlaps, mismatches, signature: cache.settledLayout, engine: cache.modelRevision };
  }, prior);
}

async function run(browser, scenario, fallback, reducedMotion) {
  const { name, count, dx = 6, dy = 0 } = scenario;
  const { texts, localStorage } = fixture(scenario);
  const page = await browser.newPage({ viewport: { width: 850, height: 560 }, reducedMotion, serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage }] } });
  const errors = [];
  page.setDefaultTimeout(15000);
  page.on("pageerror", e => errors.push(e.message));
  await page.context().route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
  await page.addInitScript(disableWorker => {
    if (disableWorker) window.Worker = undefined;
    const read = req => new Promise((ok, fail) => {
      req.onsuccess = () => ok(req.result);
      req.onerror = () => fail(req.error);
    });
    window.readCache = async prior => {
      const db = await read(indexedDB.open("lattice-cache"));
      try {
        for (let i = 0; i < 300; i++) {
          const [raw] = await read(db.transaction("semantic-cache").objectStore("semantic-cache").getAll());
          const cache = raw && JSON.parse(raw);
          if (cache?.settledLayout && cache.settledLayout !== prior) return cache;
          await new Promise(done => setTimeout(done, 50));
        }
        throw Error("No committed layout after the gesture");
      } finally { db.close(); }
    };
  }, fallback);
  const tasks = async show => {
    if (name !== "hidden") return;
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByLabel("Tasks", { exact: true }).setChecked(show);
    await page.keyboard.press("Escape");
  };
  try {
    await page.goto(origin);
    const a = await snapshot(page, count);
    assert(a.engine.includes(fallback ? "local-hybrid" : "MiniLM"), "Build both distributions with local MiniLM weights");
    assert.equal(a.mismatches + a.overlaps, 0);
    await tasks(false);
    // Drive the actual gesture with a fixed display clock, including on the old frame-dependent solver.
    await page.clock.install({ time: new Date("2026-12-01T12:00:00Z") });
    await page.clock.pauseAt(new Date("2026-12-01T12:00:02Z"));
    const { zoom, west, east } = await page.evaluate(() => {
      const [west, east] = Array.from(document.querySelectorAll(".glassnote")).slice(0, 2).map(el => {
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      return { zoom: new DOMMatrix(getComputedStyle(document.querySelector(".space-content")).transform).a, west, east };
    });
    await page.mouse.move(west.x, west.y);
    await page.mouse.down();
    if (name === "detour") {
      await page.mouse.move(east.x - 42, east.y + 10, { steps: 6 });
      await page.clock.runFor(304);
    }
    await page.mouse.move(west.x + dx, west.y + dy, { steps: 6 });
    await page.clock.runFor(208);
    await page.mouse.up();
    await page.clock.resume();
    if (name === "hidden") await page.evaluate(async sig => { await window.readCache(sig); }, a.signature);
    await tasks(true);
    const b = await snapshot(page, count, a.signature);
    await page.reload();
    const c = await snapshot(page, count);
    assert.deepEqual(errors, []);
    assert.deepEqual(a.points.slice(1, 3), b.points.slice(1, 3));
    const delta = i => b.points[i].map((v, j) => v - a.points[i][j]);
    const [tx, ty] = delta(0);
    assert(Math.hypot(tx * zoom - dx, ty * zoom - dy) < .01, "Missed pin gesture");
    let eastPx = 0, westErrorPx = 0, wrongSide = 0;
    for (const [i, text] of texts.entries()) {
      const west = text.includes("[[West orchard]]");
      if (!west && !text.includes("[[East gate]]")) continue;
      const [x, y] = delta(i);
      if (west) westErrorPx = Math.max(westErrorPx, Math.hypot(x - tx, y - ty) * zoom);
      else eastPx = Math.max(eastPx, Math.hypot(x, y) * zoom);
      const d = j => Math.hypot(...b.points[i].map((v, k) => v - b.points[j][k]));
      if (west ? d(0) > d(1) : d(1) > d(0)) wrongSide++;
    }
    return { start: a.points, finish: b.points, eastPx, westErrorPx, wrongSide,
      reload: equal(b.points, c.points) && b.signature === c.signature,
      overlaps: b.overlaps, cacheMismatches: b.mismatches + c.mismatches };
  } finally { await page.context().close(); }
}

let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const results = [];
  for (const scenario of cases) {
    console.error(scenario.name, scenario.count);
    const rows = [];
    let matchingPairs = 0;
    for (const fallback of [true, false]) {
      const reduced = await run(browser, scenario, fallback, "reduce");
      const live = await run(browser, scenario, fallback, "no-preference");
      assert.deepEqual(reduced.start, live.start);
      if (equal(reduced.finish, live.finish)) matchingPairs++;
      rows.push(reduced, live);
    }
    const max = key => +Math.max(...rows.map(r => r[key])).toFixed(3);
    const sum = key => rows.reduce((n, r) => n + r[key], 0);
    results.push({ ...scenario, matchingPairs, exactDrops: rows.filter(r => r.eastPx < .001 && r.westErrorPx < .001).length,
      maxEastPx: max("eastPx"), maxWestErrorPx: max("westErrorPx"), reloads: sum("reload"),
      overlaps: sum("overlaps"), cacheMismatches: sum("cacheMismatches"), wrongSide: sum("wrongSide") });
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform + "/" + process.arch,
    chromium: browser.version(), results }, null, 2));
} finally { await browser?.close(); await server.close(); }
