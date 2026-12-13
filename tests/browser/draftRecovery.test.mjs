import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";
import { hashContent } from "../../src/engine/embedder.ts";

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

const id = "2026-12-01@1";
const saved = "Original";
const prefix = 'lattice-draft:v1:"":';
const otherKey = 'lattice-draft:v1:"other":foreign';
const backup = (text, updated) => JSON.stringify({ id, text, updated, baseHash: hashContent(saved) });

async function open(t, init) {
  const records = {
    "lattice-days": JSON.stringify({ [id]: saved }),
    [prefix + "newest"]: backup("최근 수정 🌿", 3),
    [prefix + "older"]: backup("先前的草稿", 2),
    [prefix + "malformed"]: "{",
    [otherKey]: backup("Other Space", 4),
  };
  const context = await browser.newContext({
    viewport: { width: 850, height: 560 }, reducedMotion: "reduce", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage:
      Object.entries(records).map(([name, value]) => ({ name, value })) }] },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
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
  await page.addInitScript(() => { window.Worker = undefined; });
  if (init) await page.addInitScript(init);
  await page.goto(origin);
  const field = page.locator("textarea");
  const button = name => page.getByRole("button", { name, exact: true });
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("lattice-days") ?? "{}"));
  const read = key => page.evaluate(key => localStorage.getItem(key), key);
  const key = command => page.keyboard.press(command);
  assert.equal(await field.inputValue(), "최근 수정 🌿");
  return { page, button, field, key, read, stored };
}

it("offers remaining drafts without changing focus and protects a newer save on the same note", async t => {
  const { page, button, field, key, read, stored } = await open(t);
  await key("Meta+s");
  await page.getByText("Saved locally").waitFor();
  assert.equal(await field.evaluate(el => el === document.activeElement), true);
  assert.equal(await field.inputValue(), "최근 수정 🌿");
  assert.equal(await button("Review next draft").count(), 0);
  await key("Escape");
  await button("Review next draft").waitFor();
  assert.equal(await field.count(), 0);
  await button("Review next draft").focus();
  await key("Enter");
  assert.equal(await field.inputValue(), "先前的草稿");
  await page.getByText(/This will save as a new note/).waitFor();
  await key("Shift+Enter");
  await field.waitFor({ state: "detached" });
  const files = await stored();
  assert.equal(files[id], "최근 수정 🌿");
  assert.deepEqual(Object.values(files).sort(), ["先前的草稿", "최근 수정 🌿"]);
  assert.equal(await read(prefix + "newest"), null);
  assert.equal(await read(prefix + "older"), null);
  assert.equal(await read(prefix + "malformed"), "{");
  assert.equal(await read(otherKey), backup("Other Space", 4));
  await button("Workspace options").click();
  assert.equal(await page.getByRole("button", { name: /Review.*draft/ }).count(), 0);
});

it("retains drafts across erase and waits for an explicit review of the missing original", async t => {
  const { page, field, key, button, read, stored } = await open(t);
  await key("Escape");
  await button("Discard").click();
  await button("Settings").click();
  await page.locator(".erase-trigger").click();
  assert.match(await page.locator("#erase-message").innerText(), /drafts stay on this device/);
  await button("Erase all notes").click();
  await page.getByText("Your first note starts here").waitFor();
  assert.equal(await field.count(), 0);
  assert.deepEqual(await stored(), {});
  assert.equal(await read(prefix + "older"), backup("先前的草稿", 2));
  await button("Workspace options").click();
  await button("Review next draft (1)").click();
  assert.equal(await field.inputValue(), "先前的草稿");
  await key("Shift+Enter");
  await field.waitFor({ state: "detached" });
  const files = await stored();
  assert.equal(files[id], undefined);
  assert.deepEqual(Object.values(files), ["先前的草稿"]);
});

it("keeps both backups on a failed save, then rereads the remaining record on review", async t => {
  const { page, field, key, button, read, stored } = await open(t, () => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === "lattice-days" && !window.retried) {
        window.retried = true;
        throw new Error("Storage full");
      }
      write.call(this, name, value);
    };
  });
  await key("Shift+Enter");
  await page.getByText(/Storage full/).waitFor();
  assert.equal(await field.inputValue(), "최근 수정 🌿");
  assert.equal((await stored())[id], saved);
  assert.equal(await read(prefix + "older"), backup("先前的草稿", 2));
  assert.equal(await read(prefix + "newest"), backup("최근 수정 🌿", 3));
  await key("Shift+Enter");
  await button("Review next draft").waitFor();
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [prefix + "older", backup("Revised elsewhere", 5)]);
  await button("Review next draft").click();
  assert.equal(await field.inputValue(), "Revised elsewhere");
  assert.equal((await stored())[id], "최근 수정 🌿");
});

it("rechecks active locks and ignores an outdated review request while writing", async t => {
  const { page, field, key, button, read } = await open(t);
  await key("Shift+Enter");
  await button("Review next draft").waitFor();
  const other = await page.context().newPage();
  await other.addInitScript(() => { window.Worker = undefined; });
  await other.goto(origin);
  assert.equal(await other.locator("textarea").inputValue(), "先前的草稿");
  await page.bringToFront();
  await button("Workspace options").click();
  await button("Review next draft (1)").waitFor({ state: "detached" });
  assert.equal(await field.count(), 0);
  await other.close();
  await key("Escape");
  await button("Workspace options").click();
  await button("Review next draft (1)").waitFor();
  await page.evaluate(() => {
    navigator.locks.query = () => new Promise(resolve => { window.resumeReview = () => resolve({ held: [] }); });
  });
  await button("Review next draft (1)").click();
  await key("Meta+n");
  await field.fill("New composition");
  await field.dispatchEvent("compositionstart", { data: "한" });
  await page.evaluate(() => window.resumeReview());
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await field.inputValue(), "New composition");
  assert.equal(await field.evaluate(el => el === document.activeElement), true);
  assert.equal(await read(prefix + "older"), backup("先前的草稿", 2));
  await field.dispatchEvent("compositionend", { data: "한" });
});
