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
  // Warm cards can be present before the first ResizeObserver delivery.
  const ready = (count = notes.length) => page.waitForFunction(n => {
    const plane = document.querySelector(".space-map");
    return document.querySelectorAll(".glassnote").length === n &&
      plane?.querySelector("canvas")?.width === Math.round(plane.clientWidth * devicePixelRatio);
  }, count);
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

  // A task pin stays authoritative when its type is filtered out. Two
  // ordinary pins remain visible so Auto place can run while it is hidden.
  for (const i of [3, 8]) {
    await card(i).focus();
    await page.keyboard.press("p");
    await page.waitForFunction(key => JSON.parse(localStorage.getItem("lattice-layout:")).notes[key].pinned, id(i));
  }
  const hideTasks = async () => {
    await button("Workspace options").click();
    await page.getByLabel("Tasks", {exact: true}).uncheck();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".glassnote").count(), 7);
    assert.equal(await card(3).count(), 0);
  };
  const showTasks = async () => {
    await page.locator(".filter-count").click();
    await ready();
  };
  const visible = positions => Object.fromEntries(Object.entries(positions)
    .filter(([key]) => ![id(3), id(7)].includes(key)));
  const pinned = await world();
  const beforeFiltered = await layout();
  await hideTasks();
  assert.deepEqual(await world(), visible(pinned), "hiding a pin moved other cards");
  await button("Search this Space").click();
  await page.getByRole("combobox").fill("Reserve the seminar room for Friday");
  await page.locator(`.glassnote.search-focus[data-note-id="${id(3)}"]`).waitFor();
  assert.equal(await page.locator(".glassnote").count(), 8);
  assert.equal(await card(3).getAttribute("aria-keyshortcuts"), "ArrowLeft ArrowRight ArrowUp ArrowDown [ ]",
    "search-only cards should allow navigation but never pinning");
  await card(3).dispatchEvent("keydown", {key:"p", code:"KeyP", bubbles:true});
  assert.deepEqual((await layout())[id(3)], beforeFiltered[id(3)], "search preview released a hidden pin");
  await page.keyboard.press("Escape");
  await card(3).waitFor({state: "detached"});
  await showTasks();
  assert.deepEqual(await world(), pinned, "restoring a pin moved other cards");
  await hideTasks();
  await card(1).focus();
  await page.keyboard.press("Enter");
  await button("Edit Markdown").click();
  await page.locator("textarea").fill("See [[2026-12-01@3]] for seminar details.");
  await page.keyboard.press("Shift+Enter");
  await card(1).filter({hasText:"seminar details"}).waitFor();
  // Authored text is visible before the replacement semantic graph settles.
  await page.locator(".auto-place-button:enabled").waitFor();
  const afterEdit = await world();
  await showTasks();
  assert.deepEqual(visible(await world()), afterEdit, "edit lost the hidden pin's gravity");
  await hideTasks();
  await page.locator(".auto-place-button").click();
  await page.waitForFunction(({key, time}) =>
    JSON.parse(localStorage.getItem("lattice-layout:")).notes[key].updatedAt !== time,
    {key: id(8), time: beforeFiltered[id(8)].updatedAt});
  const filteredAuto = await layout();
  assert.notDeepEqual(filteredAuto[id(2)], beforeFiltered[id(2)]);
  assert.deepEqual(filteredAuto[id(3)], beforeFiltered[id(3)], "Auto place changed a hidden pin");
  await showTasks();
  const restored = await world();
  await page.waitForTimeout(300);
  await page.reload();
  await ready();
  assert.deepEqual(await world(), restored, "partial filtered layout persisted to cache");

  // Changing a different spacing control interrupts a running Auto place.
  await page.emulateMedia({reducedMotion: "no-preference"});
  await page.locator(".auto-place-button:enabled").waitFor();
  await button("Settings").click();
  await page.getByRole("slider", {name: "Pinned note distance"}).press("ArrowRight");
  await page.locator(".auto-place-button[aria-busy=true]").waitFor();
  await page.getByRole("slider", {name: "Floating note distance"}).press("ArrowRight");
  await page.locator(".auto-place-button[aria-busy=false]").waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(await layout(), filteredAuto, "interrupted control moved pins");

  // Starting Auto place, interrupting it with a drag, then pressing Escape
  // must resume the earlier floating-distance animation.
  await page.locator(".auto-place-button").click();
  await page.locator(".auto-place-button[aria-busy=true]").waitFor();
  const pin = await card(2).boundingBox();
  const x = pin.x + pin.width / 2, y = pin.y + pin.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 56, y - 32, {steps: 3});
  await page.locator(".glassnote.dragging").waitFor();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.locator(".auto-place-button[aria-busy=false]").waitFor();
  await page.waitForFunction(before => [...document.querySelectorAll(".glassnote")]
    .some(n => n.style.transform !== before[n.dataset.noteId]), await world());
  assert.deepEqual(await layout(), filteredAuto, "cancelled drag changed a pin");
  await page.emulateMedia({reducedMotion: "reduce"});

  // A malformed layout disables drag but must not hide readable cards or
  // replace the unrecognized file. This context contains synthetic data only.
  await page.evaluate(() => localStorage.setItem("lattice-layout:", "{"));
  await page.reload();
  await ready();
  await card(2).focus();
  await page.keyboard.press("p");
  assert.equal(await card(2).getAttribute("aria-keyshortcuts"), "ArrowLeft ArrowRight ArrowUp ArrowDown [ ]",
    "read-only cards should allow navigation but never pinning");
  const readonly = await card(2).boundingBox();
  await page.mouse.move(readonly.x + 20, readonly.y + 20);
  await page.mouse.down();
  await page.mouse.move(readonly.x + 84, readonly.y + 50, {steps: 4});
  await page.mouse.up();
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-layout:")), "{");
  assert.equal(await page.locator(".glassnote.pinned").count(), 0);

  // Force the local fallback to isolate a wikilink and tag from neural
  // similarity. A second Alpha title invalidates the untouched follower's
  // link. Its new winner is the right pin even though only note 4 was added.
  const pins = [-2000, 2000].map((x, i) => ({
    id: id(i + 1), date: "2026-12-01", pinned: true, captureOrder: i + 1, x, y: 0,
  }));
  await page.evaluate(({docs, pins}) => {
    localStorage.setItem("lattice-days", JSON.stringify(docs));
    localStorage.setItem("lattice-layout:", JSON.stringify({
      version: 1, nextCaptureOrder: 3, notes: Object.fromEntries(pins.map(pin => [pin.id, pin])),
    }));
  }, {pins, docs: {
    [id(1)]: "# Alpha\n\nLocal tax advice to business owners",
    [id(2)]: "Archive review #blue",
    [id(3)]: "Compare [[Alpha]] with #blue. Telescope measurements once the clouds break",
  }});
  await page.addInitScript(() => { window.Worker = undefined; });
  await page.reload();
  await ready(3);
  const left = await world();
  const followerX = positions => (Number(positions[id(3)].match(/[-\d.]+/)[0]) - 620) / 2;
  assert.ok(followerX(left) < -1600);
  await page.keyboard.press("Enter");
  await page.locator("textarea").fill("# Alpha\n\nBike repair guide explaining how to adjust the bicycle derailleur and lubricate bearings.");
  await page.keyboard.press("Shift+Enter");
  await ready(4);
  await page.locator(".auto-place-button:enabled").waitFor();
  const right = await world();
  assert.ok(followerX(right) > 1600, "new ambiguity left follower at its old pin");
  for (const pin of pins) assert.equal(right[pin.id], left[pin.id]);
  await page.waitForTimeout(300);
  await page.reload();
  await ready(4);
  assert.deepEqual(await world(), right, "reassigned follower drifted on warm restart");

  assert.deepEqual(errors, []);
  console.log("Passed reload, pinned filters, hidden-pin edits, keyboard pin, drag, Escape, Auto place, spacing interruption, unpin, read-only layout, duplicate-title pin reassignment.");
} finally {
  await browser.close();
}
