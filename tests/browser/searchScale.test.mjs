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

const count = 172;
const id = i => "2026-12-01@" + String(i).padStart(4, "0");
const query = '"fieldnote"';

async function open(t) {
  const files = Object.fromEntries(Array.from({ length: count }, (_, i) => [
    id(i), "Fieldnote " + i + (i % 2 ? " · 機率論讀書會，研究進度與最佳化題目，明天開會前先看完上次討論的章節和筆記。" : " · 산책"),
  ]));
  const page = await browser.newPage({
    viewport: { width: 850, height: 560 }, reducedMotion: "reduce", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: "lattice-days", value: JSON.stringify(files) }, { name: "lattice-stars", value: "false" },
    ] }] },
  });
  const errors = [];
  page.setDefaultTimeout(6000);
  page.on("pageerror", e => errors.push(e.message));
  await page.context().route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("Unexpected external request");
    return route.abort();
  });
  t.after(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });
  await page.addInitScript(() => { window.Worker = undefined; });
  await page.goto(origin);
  await page.locator(".glassnote").first().waitFor();
  const key = k => page.keyboard.press(k);
  await key("Meta+f");
  const box = page.getByRole("combobox");
  const list = page.getByRole("listbox");
  const options = page.getByRole("option");
  const selected = page.getByRole("option", { selected: true });
  const selection = async i => {
    await page.locator("#match-" + i + '[aria-selected="true"]').waitFor();
    assert.equal(await box.getAttribute("aria-activedescendant"), "match-" + i);
    assert.equal(await selected.getAttribute("aria-posinset"), String(i+1));
    assert.equal(await selected.getAttribute("aria-setsize"), String(count));
    assert.equal(await page.locator(".glassnote.search-focus").getAttribute("data-note-id"), id(i));
    assert.ok(await selected.evaluate(el => {
      const item = el.getBoundingClientRect(), list = el.parentElement.getBoundingClientRect();
      return item.top >= list.top-1 && item.bottom <= list.bottom+1;
    }));
    assert.ok(await options.count() < 80);
  };
  await box.fill(query);
  await selection(0);
  return { page, key, list, box, options, selected, selection };
}

it("wraps straight to the last result, returns to it, and resets a shorter search", async t => {
  const { page, key, list, box, options, selection } = await open(t);
  await key("ArrowUp");
  await selection(count-1);
  const last = await list.evaluate(el => el.scrollTop);
  assert.ok(last > 6000);
  await key("Enter");
  await page.getByRole("article").waitFor();
  assert.match(await page.getByRole("article").innerText(), /Fieldnote 171/);
  await key("Meta+[");
  await selection(count-1);
  assert.equal(await list.evaluate(el => el.scrollTop), last);
  await key("ArrowDown");
  await selection(0);
  assert.equal(await list.evaluate(el => el.scrollTop), 0);
  await key("ArrowUp");
  await box.fill('"Fieldnote 140"');
  assert.equal(await options.count(), 1);
  assert.match(await options.innerText(), /Fieldnote 140/);
  assert.equal(await list.evaluate(el => el.scrollTop), 0);
  await box.fill(query);
  await selection(0);
});

it("keeps the active descendant mounted across wheel jumps, hover and resize", async t => {
  const { page, key, list, box, selected, selection } = await open(t);
  const pos = await list.boundingBox();
  const x = pos.x + 40, y = pos.y + 20;
  await page.mouse.move(x, y);
  await list.evaluate(el => {
    el.addEventListener("scroll", () => requestAnimationFrame(() => {
      const { x, y } = el.getBoundingClientRect();
      const row = document.elementFromPoint(x + 40, y + 20)?.closest('[role="option"]');
      window.firstFrame = Number(row?.getAttribute("aria-posinset") ?? 0);
    }), { once: true });
  });
  await page.mouse.wheel(0, 4500);
  await page.waitForFunction(() => window.firstFrame !== undefined);
  assert.ok(await page.evaluate(() => window.firstFrame) > 60, "Wheel jump left an empty frame");
  assert.equal(await box.getAttribute("aria-activedescendant"), "match-0");
  assert.equal(await selected.getAttribute("id"), "match-0");
  await page.setViewportSize({ width: 1240, height: 950 });
  const bottom = await list.boundingBox();
  const bx = bottom.x + 24, by = bottom.y + bottom.height - 56;
  await page.mouse.move(bx, by);
  const hovered = await page.evaluate(({bx,by}) => Number(document.elementFromPoint(bx,by)
    ?.closest('[role="option"]')?.getAttribute("aria-posinset")) - 1, {bx,by});
  assert.ok(hovered > 60);
  const top = await list.evaluate(el => el.scrollTop);
  await selection(hovered);
  await key("Enter");
  await page.getByRole("article").waitFor();
  assert.match(await page.getByRole("article").innerText(), new RegExp("Fieldnote " + hovered + " ·"));
  await key("Meta+[");
  await selection(hovered);
  assert.equal(await list.evaluate(el => el.scrollTop),top);
  await key("ArrowDown");
  await selection(hovered + 1);
});
