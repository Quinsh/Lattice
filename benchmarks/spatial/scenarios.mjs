// Usage: node benchmarks/spatial/scenarios.mjs [preview-port]
// Start a local Vite preview of the production build first. No desktop profile is used.
import { chromium } from "playwright";
import assert from "node:assert/strict";

const port = Number(process.argv[2] ?? 4173);
assert(Number.isInteger(port) && port > 0 && port < 65536);
const origin = "http://127.0.0.1:" + port;
const notes = [
  "# Random walks\n\nHow often does the walker return to the origin?\n\nSee [[Markov chains]] for the seminar.",
  "# Markov chains\n\nLong-run behavior and transition probabilities.\n\n- [ ] Draw a transition diagram\n- [x] Review the recurrence proof",
  "- [ ] Reserve the seminar room for Friday",
  "서울 여행\n북촌에서 아침 산책",
  "臺北散步\n傍晚到河邊看夕陽。",
  "Winter light on the river\nTry a longer exposure after sunset.",
  "- [x] Pick up the film scans",
  "# Reading group\n\nDiscuss random walks and stopping times next week.",
  "Coffee with Mina at 10\nBring the photos from Seoul.",
];
const id = i => "2026-12-01@" + i;
const files = Object.fromEntries(notes.map((text, index) => [id(index + 1), text]));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage({
    viewport: {width: 1240, height: 800},
    reducedMotion: "reduce",
    serviceWorkers: "block",
    storageState: {cookies: [], origins: [{ origin, localStorage: [
      {name: "lattice-days", value: JSON.stringify(files)},
    ]}]},
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("Nonlocal request");
    return route.abort();
  });
  const button = name => page.getByRole("button", {name, exact: true});
  const card = i => page.locator(`[data-note-id="${id(i)}"]`);
  const ready = () => page.waitForFunction(n => document.querySelectorAll(".glassnote").length === n, notes.length);
  const layout = () => page.evaluate(() => JSON.parse(localStorage.getItem("lattice-layout:")).notes);
  const world = () => page.locator(".glassnote").evaluateAll(cards =>
    Object.fromEntries(cards.map(n => [n.dataset.noteId, n.style.transform])));
  const drag = async (i, dx, dy) => {
    const before = (await layout())[id(i)];
    const box = await card(i).boundingBox();
    assert(box);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, {steps: 8});
    await page.mouse.up();
    await page.waitForFunction(id => document.querySelector(`[data-note-id="${id}"]`)?.classList.contains("pinned"), id(i));
    await page.waitForFunction(({before, key}) => {
      const now = JSON.parse(localStorage.getItem("lattice-layout:")).notes[key];
      return now.pinned && (now.x !== before.x || now.y !== before.y);
    }, {before, key: id(i)});
    assert.equal(await page.locator(".paper-backdrop[open]").count(), 0);
  };

  await page.goto(origin);
  await ready();
  const initial = await world();
  const zoom = await page.locator(".space-content").evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
  const rects = await page.locator(".glassnote").evaluateAll(cards => cards.map(n => n.getBoundingClientRect().toJSON()));
  for (const [i, a] of rects.entries()) {
    assert(a.left > 0 && a.right < 1240 && a.top > 50 && a.bottom < 730);
    for (const b of rects.slice(i + 1)) {
      assert(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    }
  }
  console.log("Fit zoom", zoom);
  // Let the short cache-write debounce finish before testing a reload.
  await page.waitForTimeout(300);
  await page.reload();
  await ready();
  assert.deepEqual(await world(), initial, "cached restart moved cards");
  await button("Workspace options").click();
  await page.getByLabel("Tasks", {exact:true}).uncheck();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".glassnote").count(), 7);
  await button("Workspace options").click();
  await page.getByLabel("Tasks", {exact:true}).check();
  await page.keyboard.press("Escape");
  await ready();
  assert.deepEqual(await world(), initial, "filter round trip moved cards");

  const first = await card(1).boundingBox();
  const cx = first.x + first.width / 2, cy = first.y + first.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 57, cy + 44, {steps: 5});
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(await world(), initial, "cancelled drag left a temporary layout");
  assert.equal((await layout())[id(1)].pinned, false);
  assert.equal(await page.locator(".paper-backdrop[open]").count(), 0);
  await drag(1, 125, -52);
  await drag(2, -124, 55);
  const firstPins = await layout();
  assert(firstPins[id(1)].pinned && firstPins[id(2)].pinned);
  await page.waitForTimeout(300);
  await page.reload();
  await ready();
  assert.deepEqual(await layout(), firstPins);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await page.locator(".auto-place-button").click();
  await page.locator(".auto-place-button[aria-busy=true]").waitFor();
  await page.waitForTimeout(180);
  await drag(1, 35, -35);
  await page.locator(".auto-place-button[aria-busy=false]").waitFor();
  const afterDrag = await layout();
  assert.notDeepEqual(afterDrag[id(1)], firstPins[id(1)]);
  assert.deepEqual(afterDrag[id(2)], firstPins[id(2)], "interruption moved another fixed pin");
  const transform = (await world())[id(2)];
  const coord = transform.match(/[-\d.]+/g).map(Number);
  assert(Math.abs(coord[0] - 620 - 2 * firstPins[id(2)].x) < .01);
  assert(Math.abs(coord[1] - 400 + 2 * firstPins[id(2)].y) < .01);

  await page.emulateMedia({reducedMotion:"reduce"});
  await page.locator(".auto-place-button").click();
  await page.waitForFunction(({x, id}) => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].x !== x,
    {x: afterDrag[id(1)].x, id:id(1)});
  const auto = await layout();
  assert(auto[id(1)].pinned && auto[id(2)].pinned);
  await card(1).locator(".pin-dot").click();
  await page.waitForFunction(key => !JSON.parse(localStorage.getItem("lattice-layout:")).notes[key].pinned, id(1));
  assert.equal((await layout())[id(1)].pinned, false);
  assert.deepEqual((await layout())[id(2)], auto[id(2)]);
  assert.equal(await page.locator(".paper-backdrop[open]").count(), 0);
  // A malformed layout disables drag but must not hide readable cards or
  // replace the unrecognized file. This context contains synthetic data only.
  await page.evaluate(() => localStorage.setItem("lattice-layout:", "{"));
  await page.reload();
  await ready();
  const readonly = await card(2).boundingBox();
  await page.mouse.move(readonly.x + 20, readonly.y + 20);
  await page.mouse.down();
  await page.mouse.move(readonly.x + 84, readonly.y + 50, {steps: 4});
  await page.mouse.up();
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-layout:")), "{");
  assert.equal(await page.locator(".glassnote.pinned").count(), 0);

  assert.deepEqual(errors, []);
  console.log("Passed reload, filters, drag, Escape, Auto place interruption and completion, unpin, read-only layout.");
} finally {
  await browser.close();
}
