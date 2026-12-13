import assert from "node:assert/strict";
import { it } from "node:test";
import { browser, origin } from "./session.mjs";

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

it("keeps a completed ID link on the chosen case and leaves it inactive if that file goes missing", async t => {
  const grant = "2026-12-01@ABCD", travel = "2026-12-01@abcd";
  const files = { [first]: "# Memo", [grant]: "# Grant applications", [travel]: "# Travel costs" };
  const { page, field, card, key } = await open(t, files);
  await card.click();
  await key("Meta+e");
  await field.fill("# Memo\n\nSee [[Grant");
  await key("Tab");
  const source = "# Memo\n\nSee [[" + grant + "|Grant applications]]";
  assert.equal(await field.inputValue(), source);
  await key("Shift+Enter");
  await field.waitFor({state:"detached"});
  await card.click();
  const link = page.locator("article .paper-link");
  assert.equal(await link.count(), 1);
  await link.click();
  await page.getByRole("heading", {name:"Grant applications"}).waitFor();
  await key("Escape");
  await page.evaluate(files => localStorage.setItem("lattice-days", JSON.stringify(files)), {
    [first]: source, [travel]: files[travel],
  });
  await page.reload();
  await card.click();
  assert.equal(await link.count(), 0);
  assert.equal(await page.locator("article p").textContent(), "See [[" + grant + "|Grant applications]]");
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

it("finds repeated phrases across formatting and line breaks, skipping destinations and backlinks", async t => {
  const source = [
    "# Index", "Cafe\u0301 **서울** is open.",
    "A separate paragraph without a match.\n\n".repeat(40),
    "CAFÉ\n서울 again", "[Directions](https://example.test/private-destination)",
    "~~~\n" + "Wide ".repeat(60) + "Edge token\n~~~",
  ].join("\n\n");
  const { page, card, button, key } = await open(t, { [first]: source, "2026-12-01@2": "# Another café 서울\n\n[[Index]]" });
  await card.click();
  const article = page.locator(".paper-text");
  await article.locator(".paper-backlinks").waitFor();
  const start = await article.boundingBox();
  await key("Meta+f");
  const find = page.getByRole("textbox", { name: "Find in note" });
  const status = page.locator(".paper-find [role=status]");
  await find.fill("café 서울");
  assert.deepEqual(await article.boundingBox(), start);
  assert.equal(await status.innerText(), "1 of 2");
  const activeText = () => page.evaluate(() => Array.from(CSS.highlights.get("note-find"), String)[0]);
  assert.equal(await activeText(), "Cafe\u0301 서울");
  await key("Enter");
  assert.equal(await status.innerText(), "2 of 2");
  assert.equal((await activeText()).replace(/\s+/g," "), "CAFÉ 서울");
  assert.ok(await article.evaluate(el => el.scrollTop > 500));
  await key("Meta+g");
  assert.equal(await status.innerText(), "1 of 2");
  await key("Shift+Meta+g");
  assert.equal(await status.innerText(), "2 of 2");
  await button("Previous match").click();
  assert.equal(await status.innerText(), "1 of 2");
  await button("Next match").click();
  assert.equal(await status.innerText(), "2 of 2");
  await key("Meta+f");
  assert.ok(await find.evaluate(el => el === document.activeElement && el.selectionEnd === el.value.length));
  await find.fill("private-destination");
  assert.equal(await status.innerText(), "No matches");
  assert.ok(await button("Next match").isDisabled());
  assert.equal(await article.evaluate(el => el.scrollTop), 0);
  await find.fill("edge token");
  assert.equal(await status.innerText(), "1 of 1");
  assert.ok(await article.locator("pre").evaluate(el => el.scrollLeft > 500));
  await article.evaluate(el => { el.scrollTop = 0; });
  await key("Enter");
  assert.ok(await article.evaluate(el => el.scrollTop > 500));
  await key("Escape");
  assert.equal(await page.evaluate(() => CSS.highlights.has("note-find")), false);
  assert.ok(await article.evaluate(el => el === document.activeElement));
  await key("Escape");
  await card.waitFor();
  await key("Meta+f");
  await page.getByRole("combobox").waitFor();
});

it("finds literal Markdown in source without altering text, history, selection or draft backups", async t => {
  const text = "# Test\r\n\r\nFirst **臺北**.\r\n\r\n" +
    "Keep reading and collecting examples.\r\n\r\n".repeat(50) + "🌱 Cafe\u0301\r\n**臺北**";
  const { page, card, button, key, field } = await open(t, { [first]: text });
  await card.click();
  await key("Meta+e");
  await field.evaluate(el => el.setSelectionRange(0, 0));
  await page.keyboard.insertText("Unsaved! ");
  const chosen = () => field.evaluate(el => [el.value.slice(el.selectionStart, el.selectionEnd), el.selectionStart, el.scrollTop]);
  const backups = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("lattice-draft:")));
  const before = await backups();
  const source = await field.inputValue();
  const dims = await field.boundingBox();
  await button("Find in note").click();
  const find = page.locator(".paper-find input");
  await find.fill("**臺北**");
  assert.deepEqual(await field.boundingBox(), dims);
  assert.equal((await chosen())[1], source.indexOf("**臺北**"));
  await key("Shift+Enter");
  const [highlight, offset, top] = await chosen();
  assert.equal(highlight, "**臺北**");
  assert.equal(offset, source.lastIndexOf("**臺北**"));
  assert.ok(top > 700);
  await page.setViewportSize({ width: 1120, height: 760 });
  await page.waitForFunction(() => {
    const editor = document.querySelector(".paper-source");
    const mirror = document.querySelector(".find-mirror");
    return getComputedStyle(editor).padding === getComputedStyle(mirror).padding &&
      Math.abs(mirror.scrollHeight - editor.scrollHeight) < 3;
  });
  await key("Escape");
  assert.equal(await page.locator(".find-mirror").count(), 0);
  assert.equal((await chosen())[1], offset);
  assert.ok(await field.evaluate(el => el === document.activeElement));
  await key("Meta+f");
  assert.equal(await find.inputValue(), "**臺北**");
  assert.equal(await page.locator(".paper-find [role=status]").innerText(), "2 of 2");
  await find.fill("absent");
  await button("Close find").click();
  assert.equal((await chosen())[1], offset);
  assert.equal(await field.inputValue(), source);
  assert.deepEqual(await backups(), before);
  await key(process.platform === "darwin" ? "Meta+z" : "Control+z");
  assert.equal(await field.inputValue(), text.replaceAll("\r\n", "\n"));
  assert.deepEqual(await backups(), []);
  assert.equal(await page.evaluate(id => JSON.parse(localStorage.getItem("lattice-days"))[id], first), text);
});

it("keeps composition and Return in Find separate from writing, save and global search", async t => {
  const { page, button, key, field } = await open(t);
  await key("Meta+n");
  await field.fill("New thought 春天");
  await field.dispatchEvent("compositionstart", {data:"中"});
  await key("Meta+f");
  assert.equal(await page.locator(".paper-find").count(), 0);
  await field.dispatchEvent("compositionend", {data:"中"});
  await key("Meta+f");
  const find = page.locator(".paper-find input");
  await find.fill("春天");
  await find.dispatchEvent("compositionstart", {data:"天"});
  for (const command of ["Enter", "Shift+Enter", "Meta+s", "Meta+k", "Escape"]) await key(command);
  assert.ok(await find.isVisible());
  await find.dispatchEvent("compositionend", {data:"天"});
  await key("Shift+Enter");
  await key("Meta+Enter");
  assert.equal(await field.inputValue(), "New thought 春天");
  assert.equal(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("lattice-days") || "{}")).length), 0);
  await key("Meta+k");
  await button("Keep writing").click();
  assert.equal(await field.inputValue(), "New thought 春天");
  await key("Meta+k");
  await button("Discard").click();
  await page.getByRole("combobox").waitFor();
  await key("Escape");
  assert.equal(await field.count(), 0);
});

it("cancels Space search back to the saved source with its selection, scroll and native Undo", async t => {
  const text = "# Journal\n\n" + "Daily entry with some detail.\n\n".repeat(80);
  const { page, key, field, card, button, saved } = await open(t, { [first]: text });
  await card.click();
  await key("Meta+e");
  await field.evaluate(el => el.setSelectionRange(el.value.length,el.value.length));
  await page.keyboard.insertText("Last thought 서울");
  await key("Meta+s");
  await saved();
  const state = () => field.evaluate(el =>
    [document.activeElement === el,el.selectionStart,el.selectionEnd,el.selectionDirection,el.scrollTop]);
  await field.evaluate(el => {
    el.setSelectionRange(410,420,"backward");
    el.scrollTop = 440;
    window.editing = el;
  });
  const original = await state();
  assert.equal(original[4],440);
  for (const byKey of [true,false]) {
    await key("Meta+k");
    const box = page.getByRole("combobox");
    await box.waitFor();
    assert.equal(await box.evaluate(el => document.activeElement === el),true);
    await box.fill("journal");
    await page.getByRole("option").first().waitFor();
    assert.equal(await field.isVisible(),false);
    if (byKey) await key("Escape");
    else await button("Close search").click();
    await field.waitFor({timeout:1200});
    assert.equal(await field.evaluate(el => window.editing === el), true);
    assert.deepEqual(await state(),original);
  }
  await key(process.platform === "darwin" ? "Meta+z" : "Control+z");
  assert.equal(await field.inputValue(), text);
  assert.equal(await page.locator(".paper-foot").getByText("Unsaved changes").count(),1);
  await key("Meta+k");
  await button("Discard").click();
  await page.getByRole("combobox").waitFor();
  await key("Escape");
  assert.equal(await field.count(),0);
});

for (const byKey of [false, true]) it("closes a failed recovery warning before searching via " + (byKey ? "Escape" : "Continue"), async t => {
  const { page, key, field, button, saved } = await open(t);
  await page.evaluate(() => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (!key.startsWith("lattice-draft:")) remove.call(this, key);
    };
  });
  await key("Meta+n");
  await field.fill("Keep this");
  await page.keyboard.insertText(" message");
  await key("Meta+k");
  await button("Save and search").click();
  await button("Continue").waitFor();
  if (byKey) await key("Escape");
  else await button("Continue").click();
  const box = page.getByRole("combobox");
  await box.waitFor();
  assert.equal(await page.locator("dialog:modal").count(), 0);
  assert.ok(await box.evaluate(el => document.activeElement === el));
  await page.keyboard.insertText("Keep");
  assert.equal(await box.inputValue(), "Keep");
  await key("Escape");
  await saved();
  assert.equal(await page.locator("dialog:modal").count(), 1);
  await key("Meta+z");
  assert.equal(await field.inputValue(), "Keep this");
  assert.deepEqual(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("lattice-days")))), ["Keep this message"]);
});

it("resumes reader history after Escape and opens a chosen match as a fresh reading", async t => {
  const { page, key, field, button, card } = await open(t, {
    [first]: "# Journal\n\nSee [[Lecture]]",
    "2026-12-01@2": "# Lecture\n\n" + "Some context\n\n".repeat(60) + "A special formula",
  });
  await card.waitFor();
  await key("Meta+f");
  const input = page.getByRole("combobox");
  await input.fill("Journal");
  await key("Enter");
  await button("Lecture").click();
  const article = page.locator("article");
  await article.evaluate(el => { el.scrollTop = 440; });
  await key("Meta+k");
  await input.fill("other words");
  await key("Escape");
  await article.waitFor({timeout:1200});
  assert.equal(await article.evaluate(el => document.activeElement === el && el.scrollTop),440);
  await key("Meta+[");
  await button("Forward").waitFor();
  await button("Back to results").click();
  assert.equal(await input.inputValue(),"Journal");
  await input.fill("Lecture");
  await key("Enter");
  await page.getByRole("heading",{name:"Lecture"}).waitFor();
  await key("Meta+e");
  await field.waitFor();
  await key("Meta+k");
  await input.fill('"special formula"');
  await key("Enter");
  assert.equal(await article.locator("mark").textContent(),"special formula");
  assert.ok(await article.evaluate(el => el.scrollTop > 500));
  await button("Back to results").click();
  assert.equal(await input.inputValue(),'"special formula"');
  await key("Escape");
  assert.equal(await field.count(),0);
});

it("leaves the note when deliberately returning to the map or capturing from Space search", async t => {
  const { page, key, field, card } = await open(t, { [first]:"# Journal" });
  await card.click();
  await key("Meta+k");
  await page.getByRole("combobox").waitFor();
  await page.mouse.click(70,310);
  await page.getByRole("combobox").waitFor({state:"hidden"});
  assert.equal(await field.count(),0);
  await key("Meta+f");
  await key("Escape");
  assert.equal(await field.count(),0);
  await card.click();
  await key("Meta+k");
  await key("Meta+n");
  await field.waitFor();
  assert.equal(await field.inputValue(),"");
  await key("Escape");
  assert.equal(await field.count(),0);
});

it("lets older WebViews navigate and exit Find without the custom highlight API", async t => {
  const { page, card, key, field } = await open(t, { [first]: "An **early** clue\n\n" + "Further notes\n\n".repeat(35) + "One last clue" });
  await page.evaluate(() => Object.defineProperty(window, "Highlight", { value: undefined }));
  await card.click();
  await key("Meta+f");
  const find = page.locator(".paper-find input");
  await find.fill("clue");
  await key("Enter");
  assert.equal(await page.locator(".paper-find [role=status]").innerText(), "2 of 2");
  assert.ok(await page.locator("article").evaluate(el => el.scrollTop > 200));
  await key("Escape");
  await key("Meta+e");
  await key("Meta+f");
  await find.fill("**early**");
  // ResizeObserver may replace the first highlight while the field settles.
  await page.waitForFunction(() => document.querySelector(".find-spot")?.getBoundingClientRect().width > 50);
  await key("Escape");
  assert.equal(await field.evaluate(el => el.value.slice(el.selectionStart,el.selectionEnd)), "**early**");
  assert.equal(await page.locator(".find-mirror").count(), 0);
});

it("follows the latest Find across modes instead of replacing an earlier source match", async t => {
  const weeks = Array.from({length: 64}, (_, i) => "Week " + (i + 1) + " — journal entry");
  const source = weeks.join("\r\n\r\n");
  const { page, card, key, field } = await open(t, {[first]: source});
  const article = page.locator(".paper-text");
  const find = async query => {
    await key("Meta+f");
    await page.locator(".paper-find input").fill(query);
    await key("Escape");
  };
  await card.click();
  await article.getByText(weeks[47]).evaluate(el => el.scrollIntoView({block:"center"}));
  await key("Meta+e");
  await find("Week 12");
  await key("Meta+e");
  const visible = await article.getByText(weeks[11]).evaluate(el => {
    const bounds = el.closest("article").getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
  });
  assert.ok(visible, "source Find takes precedence over the previous reader scroll");
  await find("Week 26");
  await key("Meta+e");
  const selected = () => field.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd));
  assert.equal(await selected(), "Week 26");
  await page.keyboard.insertText("Change");
  assert.equal(await field.inputValue(), source.replaceAll("\r\n","\n").replace("Week 26", "Change"));
  await key("Meta+z");
  assert.equal(await field.inputValue(), source.replaceAll("\r\n","\n"));
});

it("carries a repeated Find directly into source and never selects across Markdown delimiters", async t => {
  const source = "[Index](https://example.test/topic)\r\n\r\nFirst topic\r\n\r\n" +
    "Other material.\r\n\r\n".repeat(48) + "Last topic\r\n\r\nVisit Cafe\u0301 **서울** in spring";
  const { page, card, key, field } = await open(t, {[first]: source});
  const plain = source.replaceAll("\r\n", "\n");
  await card.click();
  const query = page.locator(".paper-find input");
  await key("Meta+f");
  await query.fill("topic");
  await key("Enter");
  await key("Meta+e");
  await field.waitFor();
  const selected = () => field.evaluate(el => [el.selectionStart,el.value.slice(el.selectionStart, el.selectionEnd)]);
  assert.deepEqual(await selected(), [plain.lastIndexOf("topic"), "topic"]);
  await key("Meta+e");
  await key("Meta+f");
  await query.fill("café 서울");
  await key("Escape");
  await key("Meta+e");
  assert.deepEqual(await selected(), [plain.indexOf("Cafe"), ""]);
  assert.equal(await field.inputValue(), plain);
});

it("centers a Find deep inside one continuous paragraph and respects later manual selection", async t => {
  const text = Array.from({length:800}, (_, i) => "Observation " + i + " came from the rain gauge.").join(" ");
  const { page, card, field, key } = await open(t, { [first]: text });
  await card.click();
  await key("Meta+e");
  await key("Meta+f");
  await page.locator(".paper-find input").fill("Observation 714");
  await key("Meta+e");
  const article = page.locator(".paper-text");
  const inView = await article.evaluate(el => {
    const node = el.querySelector("p").firstChild;
    const index = node.data.indexOf("Observation 714");
    const range = new Range();
    range.setStart(node, index);
    range.setEnd(node, index+15);
    const hit = range.getBoundingClientRect(), box = el.getBoundingClientRect();
    return hit.top >= box.top && hit.bottom <= box.bottom;
  });
  assert.ok(inView);
  await key("Meta+e");
  await field.evaluate(el => { el.setSelectionRange(14, 20, "backward"); el.scrollTop = 10; });
  await key("Meta+e");
  await key("Meta+e");
  assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.selectionEnd, el.selectionDirection, el.scrollTop]),
    [14, 20, "backward", 10]);
});

it("uses a caret for an entity or escape and selects only literal text beside it", async t => {
  const source = "A&amp;B and an amp example\r\n\r\nRead \\* next\r\n\r\n" +
    "D&amp;E before D&E\r\n\r\nPrefix &amp; suffix";
  const { page, key, card, field } = await open(t, { [first]: source });
  await card.waitFor();
  const plain = source.replaceAll("\r\n", "\n");
  for (const [query, spelling, selection] of [
    ["&", "&amp;", ""], ["*", "\\*", ""], ["D&E", "D&amp;E", ""],
    ["amp", "amp example", "amp"], ["Prefix", "Prefix", "Prefix"], ["suffix", "suffix", "suffix"],
  ]) {
    await key("Meta+k");
    await page.getByRole("combobox").fill('"' + query + '"');
    await page.getByRole("option").click();
    await page.locator("article mark").waitFor();
    await key("Meta+e");
    const at = plain.indexOf(spelling);
    assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.value.slice(el.selectionStart, el.selectionEnd)]), [at, selection]);
    await page.keyboard.insertText("X");
    assert.equal(await field.inputValue(), plain.slice(0, at) + "X" + plain.slice(at + selection.length));
    await key("Meta+z");
    await key("Escape");
    await field.waitFor({ state: "detached" });
  }
});

it("edits a visible match after a BOM and preserves hidden URLs, aliases and CRLF", async t => {
  const original = "\uFEFF[Guide](https://example.test/Plan)\r\n\r\n**Plan**\r\n\r\n" +
    "[More](https://example.test/A&B) **A&amp;B**\r\n\r\nSee [[Project Plan|Plan]]";
  const { page, key, card, field, saved } = await open(t, {
    [first]: original, "2026-12-01@2": "# Project Plan",
  });
  await card.click();
  const locate = async query => {
    await key("Meta+f");
    await page.locator(".paper-find input").fill(query);
    await key("Escape");
    await key("Meta+e");
    await field.waitFor();
    return field.evaluate(el => [el.selectionStart, el.value.slice(el.selectionStart, el.selectionEnd)]);
  };
  const plain = original.replaceAll("\r\n", "\n");
  assert.deepEqual(await locate("Plan"), [plain.indexOf("**Plan") + 2, "Plan"]);
  await page.keyboard.insertText("Roadmap");
  await key("Meta+e");
  const edited = plain.replace("**Plan**", "**Roadmap**");
  assert.deepEqual(await locate("A&B"), [edited.indexOf("A&amp;B"), ""]);
  await key("Meta+e");
  assert.deepEqual(await locate("Plan"), [edited.lastIndexOf("Plan"), "Plan"]);
  await page.keyboard.insertText("路线");
  await key("Meta+s");
  await saved();
  const file = await page.evaluate(id => JSON.parse(localStorage.getItem("lattice-days"))[id], first);
  assert.equal(file, original.replace("**Plan**", "**Roadmap**").replace("|Plan]]", "|路线]]"));
  await key("Meta+e");
  await page.getByRole("button", { name: "路线", exact: true }).click();
  await page.locator(".paper-backlinks").waitFor();
});

for (const via of ["Find", "Space search"]) it("keeps decoded text beside a wikilink out of hidden URLs from " + via, async t => {
  // A title link is split after GFM. A generated ID alias is split before it.
  const source = "\uFEFF[[Budget]]&amp;[More](https://example.test/&)\r\n\r\n" +
    "[[Budget]]A&amp;B[More](https://example.test/A&B)\r\n\r\n" +
    "[More](https://example.test/C&D)C&amp;D[[2026-12-01@2|Budget]]";
  const { page, key, field, card } = await open(t, {
    [first]: source, "2026-12-01@2": "# Budget",
  });
  await card.waitFor();
  const plain = source.replaceAll("\r\n", "\n");
  for (const [query, spelling] of [["&", "&amp;"], ["A&B", "A&amp;B"], ["C&D", "C&amp;D"]]) {
    if (via === "Find") {
      await card.click();
      await key("Meta+f");
      await page.locator(".paper-find input").fill(query);
      await key("Escape");
    } else {
      await key("Meta+k");
      await page.getByRole("combobox").fill('"' + query + '"');
      await page.getByRole("option").click();
      await page.locator("article mark").waitFor();
    }
    await key("Meta+e");
    await field.waitFor();
    const at = plain.indexOf(spelling);
    assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.selectionEnd]), [at, at]);
    await page.keyboard.insertText("New ");
    assert.equal(await field.inputValue(), plain.replace(spelling, "New " + spelling));
    await key("Meta+z");
    assert.equal(await field.inputValue(), plain);
    await key("Escape");
    await field.waitFor({ state: "detached" });
  }
});

it("takes Space search to a visible label instead of a matching target or URL", async t => {
  const source = "\uFEFF[Guide](https://example.test/Blue) [[Ocean Blue|Blue]]";
  const { page, key, field, card } = await open(t, {
    [first]: source, "2026-12-01@2": "# Ocean Blue",
  });
  await card.waitFor();
  await key("Meta+f");
  await page.getByRole("combobox").fill('"Blue"');
  await page.getByRole("option").filter({ hasText: "Guide" }).click();
  await page.locator(".paper-text mark").waitFor();
  await key("Meta+e");
  assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.value.slice(el.selectionStart, el.selectionEnd)]),
    [source.lastIndexOf("Blue"), "Blue"]);
});

for (const via of ["Space search", "Find"]) it("edits visible link and image text before matching URLs via " + via, async t => {
  const other = "2026-12-01@2", archived = "2026-12-01@3";
  const cases = [
    ["River", "[[River]]"],
    ["Forest", "[[Missing|Forest]]"],
    ["Night", "[[2026-12-01@ff|Night]]"],
    ["Cedar", "[[" + first + "|Cedar]]"],
    ["Dawn", "![Dawn](https://example.test/Dawn)"],
    ["Pine", "[[" + other + "|Pine]]"],
    ["Maple", "[[" + archived + "|Maple]]"],
    ["Glade", "[[2026-12-01@0#1234567890abcdef|Glade]]"],
    ["大學", "[[臺灣]]大學"],
    ["Leaf", "[[" + other + "|Maple tree]]Leaf"],
  ];
  const source = "\uFEFF" + cases.map(([word, label]) =>
    "[Guide](https://example.test/" + word + ") " + label).join("\r\n\r\n");
  const plain = source.replaceAll("\r\n", "\n");
  const { page, key, card, field } = await open(t, {
    [first]: source, [other]: "A second document", [archived]: "A former document",
  }, { version: 1, nextCaptureOrder: 2, notes: {
    [archived]: { id: archived, date: "2026-12-01", captureOrder: 1, pinned: false, archivedAt: 10 },
  } });
  await card.waitFor();
  for (const [word, label] of cases) {
    if (via === "Find") {
      await card.click();
      await key("Meta+f");
      await page.locator(".paper-find input").fill(word);
      await key("Escape");
    } else {
      await key("Meta+k");
      await page.getByRole("combobox").fill('"' + word + '"');
      await page.getByRole("option").click();
      assert.deepEqual(await page.locator("article mark").allTextContents(), [word]);
    }
    await key("Meta+e");
    const at = plain.indexOf(label) + label.indexOf(word);
    assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.value.slice(el.selectionStart, el.selectionEnd)]), [at, word]);
    await page.keyboard.insertText("Edited");
    assert.equal(await field.inputValue(), plain.slice(0, at) + "Edited" + plain.slice(at + word.length));
    await key(process.platform === "darwin" ? "Meta+z" : "Control+z");
    await key("Escape");
    await field.waitFor({ state: "detached" });
  }
});

it("keeps source-only URL hits and leaves decoded image text intact", async t => {
  const source = "[Guide](https://example.test/raw-only/A&B) ![A&amp;B](https://example.test/A&B)";
  const { page, key, card, field } = await open(t, { [first]: source });
  await card.waitFor();
  for (const [query, spelling, selection] of [["raw-only", "raw-only", "raw-only"], ["A&B", "A&amp;B", ""]]) {
    await key("Meta+k");
    await page.getByRole("combobox").fill('"' + query + '"');
    await page.getByRole("option").click();
    await key("Meta+e");
    assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.value.slice(el.selectionStart, el.selectionEnd)]),
      [source.indexOf(spelling), selection]);
    await key("Escape");
    await field.waitFor({ state: "detached" });
  }
});

for (const fresh of [false,true]) it("resumes the " + (fresh ? "new" : "existing") + " editor after Save and search", async t => {
  const { page, field, card, button, key } = await open(t, { [first]:"# Research" });
  if (fresh) await key("Meta+n");
  else { await card.click(); await key("Meta+e"); }
  await field.fill("Read this paper");
  await page.keyboard.insertText(" tomorrow");
  await field.evaluate(el => { window.sourceBefore = el; el.setSelectionRange(5,9,"backward"); });
  await key("Meta+k");
  await page.getByRole("alertdialog", {name:"Save before searching?"}).waitFor();
  await button("Save and search").click();
  await page.getByRole("combobox").waitFor();
  await key("Escape");
  await field.waitFor();
  assert.deepEqual(await field.evaluate(el => [
    window.sourceBefore === el, document.activeElement === el, el.selectionStart, el.selectionEnd, el.selectionDirection,
  ]), [true,true,5,9,"backward"]);
  const files = await page.evaluate(() => JSON.parse(localStorage.getItem("lattice-days")));
  assert.ok(Object.values(files).includes("Read this paper tomorrow"));
  assert.equal(Object.keys(files).length,fresh ? 2 : 1);
  await key(process.platform === "darwin" ? "Meta+z" : "Control+z");
  assert.equal(await field.inputValue(), "Read this paper");
  await key("Escape");
  await page.getByRole("alertdialog",{name:"Discard your changes?"}).waitFor();
  await button("Discard").click();
  await field.waitFor({state:"detached"});
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("lattice-days"))),files);
});
