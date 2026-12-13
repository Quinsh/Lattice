import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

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

const first = "2026-12-01@1";
async function open(t, files = {}, layout) {
  const localStorage = [{ name: "lattice-days", value: JSON.stringify(files) }];
  if (layout) localStorage.push({ name: "lattice-layout:", value: JSON.stringify(layout) });
  const page = await browser.newPage({
    viewport: { width: 850, height: 560 }, reducedMotion: "reduce", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage }] },
  });
  page.setDefaultTimeout(4500);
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
  await page.goto(origin);
  await page.locator(".capture:enabled").waitFor();
  return {
    page, field: page.locator(".paper-source"), card: page.locator(`[data-note-id="${first}"]`),
    key: key => page.keyboard.press(key),
    button: name => page.getByRole("button", { name, exact: true }),
    saved: () => page.locator(".paper-foot").getByText("Saved locally", { exact: true }).waitFor(),
  };
}

it("keeps a partially checked list visible and preserves the focused item and source", async t => {
  const source = "- [ ] First\r\n  - [ ] Nested\r\n- [ ] Last\r\n\r\n~~~\r\n- [ ] Example\r\n~~~";
  const { page, button, card, key, saved } = await open(t, { [first]: source });
  assert.equal(await card.locator(".card-progress").textContent(), "0 / 3");
  assert.match(await card.locator(".cardtext").textContent(), /^\[ \] First/);
  await card.click();
  assert.equal(await button("Mark complete").count(), 0);
  await key("Meta+e");
  assert.equal(await button("Mark complete").count(), 0);
  await key("Meta+e");
  const task = name => page.getByRole("checkbox", { name, exact: true });
  await task("First").click();
  await saved();
  assert.equal(await task("First").evaluate(el => document.activeElement === el), true);
  await key("Escape");
  assert.equal(await card.locator(".struck").count(), 0);
  assert.equal(await card.locator(".card-progress").textContent(), "1 / 3");
  assert.match(await card.getAttribute("aria-label"), /^1 of 3 tasks complete, \[x\] First/);
  await button("Workspace options").click();
  await page.getByLabel("Completed tasks").uncheck();
  await key("Escape");
  await card.click();
  await task("Last").click();
  await saved();
  await task("Nested").click();
  await saved();
  await key("Escape");
  await card.waitFor({ state: "hidden" });
  const stored = await page.evaluate(id => JSON.parse(localStorage.getItem("lattice-days"))[id], first);
  assert.equal(stored, source.replace(/\[ \] (First|Nested|Last)/g, "[x] $1"));
});

it("keeps keyboard shortcuts in the reader during and after a preview save", async t => {
  const { page, field, key, saved } = await open(t);
  await key("Enter");
  await field.fill("Keep editing");
  await key("Meta+e");
  await page.evaluate(() => new Promise(ready => {
    navigator.locks.request("lattice-space:", () => new Promise(release => {
      window.releaseWriter = release;
      ready();
    }));
  }));
  await key("Meta+s");
  await page.getByText("Saving…", { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.activeElement.closest(".paper-backdrop") !== null));
  await page.evaluate(() => window.releaseWriter());
  await saved();
  await key("Meta+e");
  await field.waitFor();
  assert.equal(await field.inputValue(), "Keep editing");
});

it("can switch to editing after the focused task and pin actions change", async t => {
  const layout = { version: 1, nextCaptureOrder: 2, notes: { [first]: {
    id: first, date: "2026-12-01", captureOrder: 1, createdAt: 1, updatedAt: 1, pinned: true, x: 0, y: 0,
  } } };
  const { button, field, card, key, saved } = await open(t, { [first]: "- [ ] Check" }, layout);
  await card.click();
  await button("Mark complete").click();
  await saved();
  await key("Meta+e");
  await field.waitFor();
  assert.equal(await field.inputValue(), "- [x] Check");
  await key("Meta+e");
  await button("Let float").click();
  await button("Let float").waitFor({ state: "hidden" });
  await key("Meta+e");
  await field.waitFor();
});

it("selects a literal tail match once, then respects the author's selection and scroll", async t => {
  const source = "[Index](https://example.org/ID[5]+)\r\n" + "臺北 🪴\r\n".repeat(79) +
    "**ID[5]+**\r\n" + "More.\r\n".repeat(40);
  const { page, field, card, key } = await open(t, { [first]: source });
  await card.waitFor();
  await key("Meta+f");
  await page.getByRole("combobox").fill('"id[5]+"');
  await key("Enter");
  await page.locator(".paper-text mark").waitFor();
  await key("Meta+e");
  await field.waitFor();
  const location = await field.evaluate(el => {
    const style = getComputedStyle(el);
    const y = parseFloat(style.paddingTop) + 80 * parseFloat(style.lineHeight) - el.scrollTop;
    return {
      text: el.value.slice(el.selectionStart, el.selectionEnd), visible: y > 0 && y < el.clientHeight,
      inBody: el.selectionStart === el.value.lastIndexOf("ID[5]+"),
    };
  });
  assert.deepEqual(location, { text: "ID[5]+", visible: true, inBody: true });
  await field.evaluate(el => { el.setSelectionRange(1, 7, "backward"); el.scrollTop = 35; });
  await key("Meta+e");
  await key("Meta+e");
  assert.deepEqual(await field.evaluate(el =>
    [el.selectionStart, el.selectionEnd, el.selectionDirection, el.scrollTop]), [1, 7, "backward", 35]);
});

it("opens bracketed addresses locally while preserving examples and external confirmation", async t => {
  const email = "research@example.org", site = "https://example.org/books";
  const source = [
    "# Contacts", `[[${email}]] and **[[${site}|Books]]**`, `[[${site}]]`,
    `\\[[${email}]] and \`[[${site}]]\``, `[[missing@example.org]]`,
    `Visit ${site} and email ${email} or [our page](https://example.org).`,
  ].join("\n\n");
  const { page, button, card, key, field } = await open(t, {
    [first]: source, "2026-12-01@2": email, "2026-12-01@3": site,
  });
  await card.click();
  const links = page.locator(".paper-text .paper-link");
  assert.deepEqual(await links.allTextContents(), [email, "Books", site, site, email, "our page"]);
  await links.first().click();
  await page.locator(".paper-backlinks").waitFor();
  assert.equal(await page.locator(".paper-text > p").textContent(), email);
  await button("Back").click();
  for (const link of [button("Books"), links.nth(2)]) {
    await link.click();
    await page.locator(".paper-backlinks").waitFor();
    assert.equal(await page.locator(".paper-text > p").textContent(), site);
    await button("Back").click();
  }
  for (const [index, destination] of [[3, site], [4, "mailto:" + email], [5, "https://example.org/"]]) {
    await links.nth(index).click();
    assert.equal(await page.locator(".paper-external[open] #external-destination").textContent(), destination);
    await button("Cancel").click();
  }
  await key("Meta+e");
  assert.equal(await field.inputValue(), source);
});

it("follows visible tail phrases across Unicode, line breaks, emphasis and aliases without selecting hidden syntax", async t => {
  const intro = "Earlier lines 📎\r\n".repeat(70) + "\r\n";
  const cases = [
    ["café", "cafe\u0301", "cafe\u0301"],
    ["Project Aurora", "Project **Aurora**", ""],
    ["Alpha Beta", "Alpha\r\nBeta", "Alpha\nBeta"],
    ["near Daily task", "near [[2026-12-01@2|Daily]] task", ""],
    ["Korea 서울", "Korea " + "서울".normalize("NFD"), "Korea " + "서울".normalize("NFD")],
  ];
  const source = intro + cases.map(([, line]) => line).join("\r\n\r\n");
  const { page, field, card, key } = await open(t, { [first]: source, "2026-12-01@2": "# Daybook" });
  await card.waitFor();
  for (const [query, line, selection] of cases) {
    await key("Meta+f");
    await page.getByRole("combobox").fill('"' + query + '"');
    await key("Enter");
    const reader = page.locator(".paper-text");
    await reader.waitFor();
    const hit = await reader.evaluate(el => {
      const marks = [...el.querySelectorAll("mark")];
      const view = el.getBoundingClientRect(), m = marks[0]?.getBoundingClientRect();
      return {
        visible: m && m.top >= view.top && m.bottom <= view.bottom,
        text: marks.map(el => el.textContent).join("").replace(/\s+/g, " ").normalize(),
      };
    });
    assert.deepEqual(hit, { visible: true, text: query });
    await key("Meta+e");
    await field.waitFor();
    assert.deepEqual(await field.evaluate(el => ({
      start: el.selectionStart, selection: el.value.slice(el.selectionStart, el.selectionEnd), scrolled: el.scrollTop > 0,
    })), { start: source.replaceAll("\r\n", "\n").indexOf(line.replaceAll("\r\n", "\n")), selection, scrolled: true });
    await key("Escape");
    await field.waitFor({ state: "detached" });
  }
});

it("opens a long reader ready for Page Down and carries the reading position into the first edit", async t => {
  const paragraphs = Array.from({ length: 80 }, (_, i) => "Field report " + (i + 1) + " with notes from the walk.");
  const body = paragraphs.join("\r\n\r\n");
  const { page, card, key, field } = await open(t, { [first]: body });
  await card.click();
  const preview = page.locator(".paper-text");
  assert.equal(await preview.evaluate(el => document.activeElement === el), true);
  // These keys start asynchronous browser scrolls, even with Reduce Motion.
  // Finish each one before centering the paragraph used in the next assertion.
  for (const scrollKey of ["PageDown", "Space"]) {
    const start = await preview.evaluate(el => {
      window.readerScrollDone = false;
      el.addEventListener("scrollend", () => { window.readerScrollDone = true; }, { once:true });
      return el.scrollTop;
    });
    await key(scrollKey);
    await page.waitForFunction(() => window.readerScrollDone);
    assert((await preview.evaluate(el => el.scrollTop)) - start > 100);
  }
  assert.equal(await field.isVisible(), false);
  await preview.getByText(paragraphs[52]).evaluate(el => el.scrollIntoView({ block: "center" }));
  await key("Meta+e");
  const position = await field.evaluate(el => ({
    paragraph: el.value.slice(0, el.selectionStart).split("\n\n").length,
    scrolled: el.scrollTop > 0, collapsed: el.selectionStart === el.selectionEnd,
  }));
  assert.ok(Math.abs(position.paragraph - 53) <= 2, JSON.stringify(position));
  assert.ok(position.collapsed && position.scrolled);
  await key("Escape");
  await card.click();
  await preview.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await key("Meta+e");
  await field.waitFor();
  assert.ok(await field.evaluate(el => el.selectionStart === el.value.length &&
    el.scrollHeight - el.clientHeight - el.scrollTop < 3));
});
