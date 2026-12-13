import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

let browser, origin, server;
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
const undo = process.platform === "darwin" ? "Meta+z" : "Control+z";
const redo = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z";

async function open(t, source) {
  const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block",
    viewport: { width: 850, height: 560 }, storageState: { cookies: [], origins: [{ origin,
      localStorage: [{ name: "lattice-days", value: JSON.stringify({ [id]: source }) }],
    }] },
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("Nonlocal request");
    return route.abort();
  });
  t.after(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => { window.Worker = undefined; });
  await page.goto(origin);
  await page.locator(".glassnote").click();
  const key = k => page.keyboard.press(k);
  const field = page.locator(".paper-source");
  const stored = () => page.evaluate(id => ({
    file: JSON.parse(localStorage.getItem("lattice-days"))[id],
    drafts: Object.entries(localStorage).filter(([k]) => k.startsWith("lattice-draft:")).map(([, v]) => JSON.parse(v).text),
  }), id);
  const saved = () => page.getByText("Saved locally", { exact: true }).waitFor();
  const check = name => page.getByRole("checkbox", { name, exact: true }).click();
  return { page, field, key, stored, saved, check };
}

it("keeps each Preview check and earlier typing undoable with CRLF, scroll and selection", async t => {
  const original = "- [ ] Morning\r\n  - [ ] 서울 🌻\r\n\r\n" + "臺北 的天空\r\n".repeat(80) + "\r\n- [X] Evening";
  const { page, key, field, check, stored } = await open(t, original);
  await key("Meta+e");
  await field.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await page.keyboard.insertText(" café");
  const typed = original + " café";
  const one = typed.replace("[ ] 서울", "[x] 서울");
  const two = one.replace("[X]", "[ ]");
  const three = two.replace("[x] 서울", "[ ] 서울");
  await field.evaluate(el => { el.setSelectionRange(2, 11, "backward"); el.scrollTop = 175; });
  await key("Meta+e");
  await check("서울 🌻");
  await check("Evening café");
  await check("서울 🌻");
  assert.deepEqual(await stored(), { file: original, drafts: [three] });
  await key("Meta+e");
  await field.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.deepEqual(await field.evaluate(el => [
    document.activeElement === el, el.selectionStart, el.selectionEnd, el.selectionDirection, el.scrollTop,
  ]), [true, 2, 11, "backward", 175]);
  assert.deepEqual(await stored(), { file: original, drafts: [three] });
  for (const [action, steps] of [[undo, [two, one, typed, original]], [redo, [typed, one, two, three]]]) {
    for (const expected of steps) {
      await key(action);
      assert.equal(await field.inputValue(), expected.replaceAll("\r\n", "\n"));
      assert.deepEqual(await stored(), { file: original, drafts: expected === original ? [] : [expected] });
    }
  }
});

it("undoing an auto-saved check drafts the change until the next deliberate save", async t => {
  const { page, key, field, stored, saved } = await open(t, "- [ ] Bring");
  await key("Meta+e");
  await field.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await page.keyboard.type(" coffee");
  await key("Meta+s");
  await saved();
  await key("Meta+e");
  await page.getByRole("button", { name: "Mark complete" }).click();
  await saved();
  await key("Meta+e");
  assert.deepEqual(await stored(), { file: "- [x] Bring coffee", drafts: [] });
  await key(undo);
  assert.deepEqual(await stored(), { file: "- [x] Bring coffee", drafts: ["- [ ] Bring coffee"] });
  await key(undo);
  assert.equal(await field.inputValue(), "- [ ] Bring");
  await key(redo);
  await key("Meta+s");
  await saved();
  assert.deepEqual(await stored(), { file: "- [ ] Bring coffee", drafts: [] });
});

it("restores exact source and a failed save warning if the host declines native editing", async t => {
  const { page, key, field, check, stored } = await open(t, "- [ ] Original");
  await page.evaluate(id => {
    localStorage.setItem("lattice-days", JSON.stringify({ [id]: "External" }));
    document.execCommand = () => false;
  }, id);
  await check("Original");
  const warning = page.getByRole("alert").getByText(/Save failed/);
  await warning.waitFor();
  await key("Meta+e");
  assert.equal(await field.inputValue(), "- [x] Original");
  assert.ok(await warning.isVisible());
  assert.deepEqual(await stored(), { file: "External", drafts: ["- [x] Original"] });
});

it("preserves a mixed-newline file through a saved checkbox, Undo and further typing", async t => {
  const original = "- [ ] Read\r\n- [ ] Draft\n\nSome text\rParagraph\r\nEnd";
  const { page, key, field, check, stored, saved } = await open(t, original);
  await check("Read");
  await saved();
  assert.equal((await stored()).file, original.replace("[ ] Read", "[x] Read"));
  await key("Meta+e");
  await key(undo);
  await key("Meta+s");
  await saved();
  assert.deepEqual(await stored(), { file: original, drafts: [] });
  await field.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await page.keyboard.insertText(" here");
  await key("Shift+Enter");
  await field.waitFor({ state: "hidden" });
  assert.deepEqual(await stored(), { file: original + " here", drafts: [] });
});

it("keeps a wrapped open item visible and checks its exact bytes with a BOM, CRLF and definitions", async t => {
  const original = "\uFEFF- [X] Book 🌿\r\n-\r\n  [ ] Invite 서울\r\n" +
    "- [schedule]: /notes\r\n  [ ] Review schedule\r\n";
  const { page, key, field, check, stored, saved } = await open(t, original);
  const card = page.locator(".glassnote");
  assert.equal(await page.locator(".paper-text input:enabled").count(), 3);
  await check("Review schedule");
  await saved();
  const two = original.replace("[ ] Review", "[x] Review");
  assert.deepEqual(await stored(), { file: two, drafts: [] });
  await key("Escape");
  await page.getByRole("button", { name: "Workspace options" }).click();
  await page.getByLabel("Completed tasks").uncheck();
  await key("Escape");
  assert.equal(await card.locator(".card-progress").textContent(), "2 / 3");
  await card.click();
  await check("Invite 서울");
  await saved();
  const all = two.replace("[ ] Invite", "[x] Invite");
  assert.deepEqual(await stored(), { file: all, drafts: [] });
  await key("Meta+e");
  assert.equal(await field.inputValue(), all.replaceAll("\r\n", "\n"));
  await key(undo);
  assert.deepEqual(await stored(), { file: all, drafts: [two] });
  await key(redo);
  assert.deepEqual(await stored(), { file: all, drafts: [] });
  await key("Escape");
  await card.waitFor({ state: "hidden" });
});

it("does not expose a task command for a literal checkbox in list code", async t => {
  const original = "-     [ ] Example form";
  const { page, key, field, stored } = await open(t, original);
  await page.locator(".paper-text pre").waitFor();
  await key("Meta+e");
  await field.waitFor();
  assert.equal(await page.getByRole("button", { name: "Mark complete" }).count(), 0);
  assert.deepEqual(await stored(), { file: original, drafts: [] });
});
