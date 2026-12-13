import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

let browser, server, origin;
before(async () => {
  server = await preview({ configFile: false, logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
  origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// Equal embeddings break ties by note ID. Literal results instead use the
// position of the match. Release indexing and query replies independently.
function delayedWorker() {
  window.waiting = [];
  window.release = hold => {
    window.hold = hold;
    for (const respond of window.waiting.splice(0)) respond();
  };
  window.Worker = class {
    postMessage({ type, id, texts, modelId }) {
      if (type === "init") return this.onmessage({ data: { type: "ready", modelId } });
      const vectors = texts.map(() => [1, ...Array(383).fill(0)]);
      const respond = () => this.onmessage({ data: { type: "result", id, vectors } });
      if (window.hold === "*" || texts.includes(window.hold)) window.waiting.push(respond);
      else respond();
    }
    terminate() {}
  };
}

async function open(t, texts = ["Another mention", "Any mention", "Mention"]) {
  const files = Object.fromEntries(texts.map((text, i) => ["2026-12-01@" + String(i).padStart(2, "0"), text]));
  const page = await browser.newPage({
    viewport: { width: 1000, height: 650 }, reducedMotion: "reduce", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: "lattice-days", value: JSON.stringify(files) }, { name: "lattice-stars", value: "false" },
    ] }] },
  });
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.context().route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("Unexpected external request");
    return route.abort();
  });
  t.after(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });
  await page.addInitScript(delayedWorker);
  await page.goto(origin);
  await page.locator(".capture:enabled").waitFor();
  await page.locator(".glassnote").first().waitFor();
  const key = k => page.keyboard.press(k);
  const button = name => page.getByRole("button", { name, exact: true });
  const box = page.getByRole("combobox");
  const search = async query => { await key("Meta+f"); await box.fill(query); };
  const hold = () => page.evaluate(() => { window.hold = "*"; });
  const waiting = () => page.waitForFunction(() => window.waiting.length > 0);
  const release = hold => page.evaluate(value => window.release(value), hold);
  const rebuild = async () => {
    await hold();
    await button("Workspace options").click();
    await button("Rebuild semantic cache").click();
    await waiting();
    await search("mention");
    await page.getByText("Text · indexing").waitFor();
  };
  const selected = page.getByRole("option", { selected: true });
  const card = page.locator(".glassnote.search-focus");
  const reader = page.locator(".paper-text");
  return { page, box, key, button, search, rebuild, selected, card, reader, hold, waiting, release };
}

it("keeps the chosen note in view when ranking moves it beyond page one and on immediate Return from Results", async t => {
  const texts = [...Array.from({ length: 43 }, (_, i) => "Another mention " + i), "Any mention", "Mention"];
  const { page, box, key, button, rebuild, selected, card, reader, hold, waiting, release } = await open(t, texts);
  await rebuild();
  await key("ArrowDown");
  assert.equal(await selected.innerText(), "Any mention");
  await release();
  await page.locator(".search-score").getByText("1.000").first().waitFor();
  assert.equal(await box.getAttribute("aria-activedescendant"), "match-44");
  assert.equal(await card.innerText(), "Any mention");
  assert.ok(await selected.evaluate(el => {
    const row = el.getBoundingClientRect(), list = el.parentElement.getBoundingClientRect();
    return row.top >= list.top - 1 && row.bottom <= list.bottom + 1 && el.parentElement.scrollTop > 0;
  }));
  await key("Enter");
  assert.equal(await reader.innerText(), "Any mention");
  await hold();
  await button("Back to results").click();
  await key("Enter");
  await waiting();
  await release();
  assert.equal(await reader.innerText(), "Any mention");
});

it("opens the chosen text match while waiting for the first ranking after a rebuild", async t => {
  const { key, rebuild, waiting, release, reader } = await open(t);
  await rebuild();
  await key("ArrowDown");
  await release("mention");
  await waiting();
  await key("Enter");
  assert.equal(await reader.innerText(), "Any mention");
  await release();
});

it("expires an early Return and follows a hovered text result through a late reply", async t => {
  const { page, key, search, hold, release, selected, reader, card } = await open(t);
  await hold();
  await search("mention");
  await key("Enter");
  await page.getByText("Text only").waitFor();
  await page.getByRole("option").filter({ hasText: "Any mention" }).hover();
  assert.equal(await card.innerText(), "Any mention");
  await release();
  await page.getByText("Relevance", { exact: true }).waitFor();
  assert.match(await selected.innerText(), /^Any mention/);
  await key("Enter");
  assert.equal(await reader.innerText(), "Any mention");
});

it("discards old previews, hover choices and queued Returns when the query changes", async t => {
  const { page, key, box, search, hold, waiting, release, card, selected, reader } = await open(t);
  await search('"mention"');
  await page.getByRole("option").filter({ hasText: "Any mention" }).hover();
  assert.equal(await card.innerText(), "Any mention");
  await hold();
  await box.fill("mention");
  await key("Enter");
  await waiting();
  assert.equal(await card.count(), 0);
  await box.fill("mention "); // Same normalized text, different input.
  await release();
  await selected.getByText("Title").waitFor();
  assert.equal(await card.innerText(), "Mention");
  assert.equal(await reader.count(), 0);
  await hold();
  await box.fill("another");
  await key("Enter");
  await waiting();
  await box.fill("Any mention");
  await release();
  await selected.getByText("Title").waitFor();
  assert.equal(await card.innerText(), "Any mention");
  await key("Escape");
  assert.equal(await card.count(), 0);
});

it("opens filtered and visible preview cards with highlights and Results, keeping filters intact", async t => {
  const { page, key, box, button, search, card, reader } = await open(t,
    ["- [x] Return books", "Bamboo seedlings need filtered water."]);
  await button("Workspace options").click();
  await page.getByLabel("Completed tasks", { exact: true }).uncheck();
  await key("Escape");
  for (const word of ["books", "water"]) {
    const query = "“" + word + "”";
    await search(query);
    await card.locator(".cardtext").click();
    assert.equal(await reader.locator("mark").innerText(), word);
    await button("Back to results").click();
    assert.equal(await box.inputValue(), query);
    assert.match(await card.innerText(), new RegExp(word));
    await key("Escape");
    assert.equal(await page.locator(".glassnote").count(), 1);
    assert.equal(await page.locator(".glassnote").innerText(), "Bamboo seedlings need filtered water.");
  }
  await page.locator(".glassnote").click();
  await reader.waitFor();
  assert.equal(await button("Back to results").count(), 0);
});

it("keeps short excerpts whole and late hits inside the two visible lines", async t => {
  const short = "Bamboo seedlings need filtered water.";
  const long = "Earlier paragraphs. ".repeat(6) + "water";
  const { page, search } = await open(t, [short, long]);
  await search("water");
  const options = page.getByRole("option");
  await options.last().locator("mark").waitFor();
  assert.equal(await options.first().locator("span").first().innerText(), short);
  assert.ok(await options.last().locator("mark").evaluate(el =>
    el.getBoundingClientRect().bottom <= el.parentElement.getBoundingClientRect().bottom));
});

it("does not open or pin a preview on a cancelled touch, and allows the next click", async t => {
  const { page, search, card, reader, button } = await open(t);
  await search('"Any mention"');
  const { x, y, width, height } = await card.boundingBox();
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart", touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
  });
  await touch.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  assert.equal(await reader.count(), 0);
  assert.equal(await page.locator(".glassnote.pinned").count(), 0);
  await card.click();
  assert.equal(await reader.innerText(), "Any mention");
  await button("Back to results").click();
  assert.equal(await card.innerText(), "Any mention");
});

it("keeps a dragged preview under the pointer and preserves pin and release gestures", async t => {
  const { page, search, card, reader } = await open(t);
  await search('"Any mention"');
  const note = page.locator(".glassnote").filter({ hasText: "Any mention" });
  const { x, y, width, height } = await card.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 84, y + height / 2 + 42, { steps: 5 });
  await page.locator(".glassnote.dragging").waitFor();
  const dragged = await note.boundingBox();
  assert.ok(Math.abs(dragged.x - x - 84) < 1 && Math.abs(dragged.y - y - 42) < 1);
  await page.mouse.up();
  await note.locator(".pin-dot").waitFor();
  assert.equal(await reader.count(), 0);
  await search('"Any mention"');
  await card.locator(".pin-dot").click();
  assert.equal(await page.locator(".glassnote.pinned").count(), 0);
  assert.equal(await reader.count(), 0);
});

it("keeps a unique normalized title first during text-only indexing and never widens quotes", async t => {
  const { page, box, key, button, hold, waiting, search, selected, reader } = await open(t, [
    "# ＰＬＡＮ Nine\n\nRinse the tray", "Memo: PLAN Nine has moved",
  ]);
  await hold();
  await button("Workspace options").click();
  await button("Rebuild semantic cache").click();
  await waiting();
  await search("PLAN Nine");
  await page.getByText("Text · indexing").waitFor();
  assert.match(await selected.innerText(), /ＰＬＡＮ Nine/);
  await box.fill('"PLAN Nine"');
  assert.match(await selected.innerText(), /Memo: PLAN Nine/);
  assert.equal(await page.getByRole("option").count(), 1);
  await box.fill("ＰＬＡＮ   Nine");
  await key("Enter");
  await reader.waitFor();
  assert.match(await reader.innerText(), /Rinse the tray/);
});

it("reserves the result panel during a new query without clickable stale rows or a click through to the map", async t => {
  const { page, box, key, selected, card, reader, hold, waiting, release } = await open(t);
  await key("Meta+f");
  await box.fill('"mention"');
  const panel = page.locator(".search-results");
  const bounds = await panel.boundingBox();
  await hold();
  await box.fill("new query");
  await waiting();
  assert.equal(await card.count(), 0);
  assert.equal(await selected.count(), 0);
  assert.equal(await box.getAttribute("aria-activedescendant"), null);
  assert.ok(Math.abs((await panel.boundingBox()).height - bounds.height) < 1);
  await page.mouse.click(bounds.x + 55, bounds.y + bounds.height - 55);
  assert.ok(await box.evaluate(el => el === document.activeElement));
  assert.equal(await reader.count(), 0);
  await release();
  await selected.waitFor();
  await key("ArrowDown");
  assert.equal(await card.innerText(), "Any mention");
  await key("Escape");
  assert.equal(await card.count(), 0);
  assert.equal(await box.count(), 0);
});

it("does not flash through camera previews while typing but previews a pause or a deliberate choice", async t => {
  const { page, box, key, card, selected, reader } = await open(t);
  const transform = () => page.locator(".space-content").evaluate(el => el.style.transform);
  await key("Meta+k");
  const initial = await transform();
  await page.clock.install({ time: new Date("2026-12-01T08:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-01T08:01:00Z"));
  for (const text of ["m", "me", "men", "ment"]) {
    await box.fill(text);
    await page.clock.runFor(220);
    assert.equal(await selected.count(), 1);
    assert.equal(await card.count(), 0);
    assert.equal(await transform(), initial);
  }
  await page.clock.runFor(350);
  // A unique mid-word title wins over the tied reference notes.
  assert.equal(await card.innerText(), "Mention");
  assert.equal(await selected.locator(".search-score").innerText(), "Title");
  assert.notEqual(await transform(), initial);
  await box.fill("menti");
  await page.clock.runFor(180);
  await key("ArrowDown");
  assert.equal(await card.innerText(), "Another mention");
  await key("Enter");
  assert.equal(await reader.innerText(), "Another mention");
});

it("labels guesses for a missing identifier and keeps queued Return from opening one", async t => {
  const {page, box, key, card, reader, hold, waiting, release} = await open(t, [
    "Build receipt XS-418731-b", "Unrelated lunch plans", "Trip to Taipei",
  ]);
  await hold();
  await key("Meta+k");
  await box.fill("XS-418731-a");
  await key("Enter");
  await waiting();
  await release();
  await page.getByText("No exact match", {exact:true}).waitFor();
  assert.equal(await reader.count(),0);
  assert.equal(await card.count(),0);
  assert.equal(await page.getByRole("option").count(),3);
  await key("ArrowDown");
  await card.waitFor();
  await key("Enter");
  await reader.waitFor();
  await key("Escape");
  await key("Meta+k");
  await box.fill("XS-418731-b");
  await key("Enter");
  await reader.waitFor();
  assert.match(await reader.innerText(), /Build receipt/);
  await key("Escape");
  await key("Meta+k");
  await box.fill('"XS-418731-a"');
  await page.getByText("No text matches").waitFor();
  assert.equal(await page.getByRole("option").count(),0);
});

it("does not open the only similarly numbered title for a shorter missing ID", async t => {
  const {page, box, key, card, reader, hold, waiting, release} = await open(t, [
    "XS-4187319 receipt", "Unrelated lunch plans", "課題-123 workshop", "수업-123 workshop",
  ]);
  await key("Meta+k");
  for (const query of ["XS-418731", "課題-12", "수업-12"]) {
    await hold();
    await box.fill(query);
    await key("Enter");
    await waiting();
    await release();
    await page.getByText("No exact match", {exact:true}).waitFor();
    assert.equal(await reader.count(),0);
    assert.equal(await card.count(),0);
  }
  await box.fill("XS-4187319");
  await key("Enter");
  await reader.waitFor();
  assert.match(await reader.innerText(), /XS-4187319 receipt/);
});

it("puts whole codes ahead of substrings during indexing without widening quoted search", async t => {
  const { page, rebuild, box, key, reader, selected, card, release } = await open(t, [
    "XS-4187319 receipt", "# New order\n\nKeep the receipt for XS-418731.", "Mention",
  ]);
  await rebuild();
  await box.fill("XS-418731");
  assert.match(await selected.innerText(),/New order/);
  await key("Enter");
  assert.match(await reader.innerText(),/New order/);
  await key("Escape");
  await key("Meta+k");
  await box.fill("XS-41873");
  await page.getByText("No exact match",{exact:true}).waitFor();
  await page.getByText("Text · indexing").waitFor();
  assert.equal(await card.count(),0);
  await box.fill('"XS-418731"');
  await page.getByText("Exact text",{exact:true}).waitFor();
  assert.match(await selected.innerText(),/XS-4187319 receipt/);
  assert.equal(await page.getByRole("option").count(),2);
  await release();
});
