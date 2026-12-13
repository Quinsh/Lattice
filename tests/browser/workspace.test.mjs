import assert from "node:assert/strict";
import { it } from "node:test";
import { browser, origin } from "./session.mjs";

const first = "2026-12-01@1", second = "2026-12-01@2";
const sample = {
  [first]: "# Research notes\n\nRead [[Markov chains|the lecture]] and *take notes*.\n\n`[[Not a link]]`",
  [second]: "# Markov chains\n\n- [ ] Prove recurrence\n  - [x] Review notes\n\n```\n- [ ] example\n```",
};
async function open(t, { files = {}, extra = {}, init, fallback = false, width = 850 } = {}) {
  const context = await browser.newContext({
    viewport: { width, height: width === 850 ? 560 : 800 }, reducedMotion: "reduce", serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: Object.entries({
      "lattice-days": JSON.stringify(files), ...extra,
    }).map(([name, value]) => ({ name, value })) }] },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.context().route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    errors.push("Unexpected external request " + url.hostname);
    return route.abort();
  });
  if (fallback) await page.addInitScript(() => { window.Worker = undefined; });
  if (init) await page.addInitScript(init);
  t.after(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });
  await page.goto(origin);
  const key = k => page.keyboard.press(k);
  const button = name => page.getByRole("button", {name, exact: true});
  const field = page.locator("textarea");
  const card = id => page.locator(`[data-note-id="${id}"]`);
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("lattice-days") || "{}"));
  const backups = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("lattice-draft:")).length);
  await page.locator(".capture:enabled").waitFor();
  return {page, key, button, field, card, stored, backups};
}

it("recovers Unicode drafts, guards IME and retains selection and undo across Preview", async t => {
  const { page, key, field, button, stored, backups } = await open(t);
  await key("Enter");
  await field.fill("臺北\n서울 🌿");
  await field.dispatchEvent("compositionstart", { data: "漢" });
  const canUnload = () => page.evaluate(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  assert.equal(await canUnload(), false);
  assert.equal(await field.getAttribute("data-composing"), "true");
  await field.dispatchEvent("keydown", { key: "Enter", shiftKey: true, keyCode: 229, isComposing: true });
  await field.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await field.dispatchEvent("compositionend", { data: "漢" });
  assert.equal(await canUnload(), true);
  assert.equal(await field.getAttribute("data-composing"), null);
  assert.equal(await field.inputValue(), "臺北\n서울 🌿");
  assert.equal(await backups(), 1);
  assert.deepEqual(await stored(), {});
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(), "臺北\n서울 🌿");
  await key("Escape");
  await button("Keep writing").click();
  await field.evaluate(el => el.setSelectionRange(3, 5));
  await button("Preview").click();
  await button("Edit Markdown").click();
  assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.selectionEnd]), [3, 5]);
  await page.keyboard.insertText("Seoul");
  await button("Preview").click();
  await button("Edit Markdown").click();
  await key(process.platform === "darwin" ? "Meta+z" : "Control+z");
  assert.equal(await field.inputValue(), "臺北\n서울 🌿");
  await key("Shift+Enter");
  await page.locator(".glassnote").waitFor();
  assert.deepEqual(Object.values(await stored()), ["臺北\n서울 🌿"]);
  assert.equal(await backups(), 0);
});

it("discards only after confirmation and never erases a note via a whitespace save", async t => {
  const { page, button, card, key, field, stored, backups } = await open(t, { files: sample });
  await card(first).click();
  await button("Edit Markdown").click();
  await field.fill("    \n ");
  await key("Shift+Enter");
  assert.equal((await stored())[first], sample[first]);
  assert.ok(await field.isVisible());
  await field.fill("unfinished");
  await page.mouse.click(12, 120);
  await button("Discard").click();
  assert.equal(await backups(), 0);
  assert.deepEqual(await stored(), sample);
});

it("rejects a stale edit and saves a copy without changing the external revision", async t => {
  const {page, button, card, field, key, stored, backups} = await open(t, { files: sample });
  await card(first).click();
  await button("Edit Markdown").click();
  await field.fill("My local revision");
  await page.evaluate(id => {
    const data = JSON.parse(localStorage.getItem("lattice-days"));
    data[id] = "Changed in another editor";
    localStorage.setItem("lattice-days", JSON.stringify(data));
  }, first);
  await key("Shift+Enter");
  await page.getByText(/save failed|changed outside/i).first().waitFor();
  assert.equal(await field.inputValue(), "My local revision");
  assert.equal(await page.locator("[data-draft-unsafe]").count(), 1);
  assert.equal(await backups(), 1);
  await page.getByRole("button", {name:/save.*copy/i}).click();
  await page.locator(".paper-backdrop[open]").waitFor({state:"hidden"});
  const files = await stored();
  assert.equal(files[first], "Changed in another editor");
  assert.equal(Object.keys(files).length, 3);
  assert(Object.values(files).includes("My local revision"));
  assert.equal(await backups(), 0);
});

it("restores changed originals as new notes after interruption", async t => {
  const {page, button, card, field, key, stored} = await open(t, { files: sample });
  await card(first).click();
  await button("Edit Markdown").click();
  await field.fill("Unsaved before restart");
  await page.evaluate(id => localStorage.setItem("lattice-days", JSON.stringify({[id]: "New on disk"})), first);
  await page.reload();
  assert.equal(await field.inputValue(), "Unsaved before restart");
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.equal((await stored())[first], "New on disk");
  assert(Object.values(await stored()).includes("Unsaved before restart"));
});

it("keeps other documents usable with malformed layout and deeply nested Markdown", async t => {
  const {page, card, button, key, field, stored} = await open(t, {
    files: { [first]: ">".repeat(4500) + "nest [[Good]]", [second]: "Good" },
    extra: { "lattice-layout:": "{" }, fallback: true,
  });
  await page.getByRole("alert").getByText(/pinning and archiving unavailable/i).waitFor();
  await card(first).click();
  await key("Escape");
  await button("Write a note").click();
  await field.fill("Saved around damage");
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.equal((await stored())[second], "Good");
  assert(Object.values(await stored()).includes("Saved around damage"));
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-layout:")), "{");
  await button("Settings").click();
  assert.ok(await page.locator(".erase-trigger").isDisabled());
});

it("keeps focus in overlays, switches Spaces, and restores the last one", async t => {
  const {page, key, button, field, card, stored} = await open(t, { files: sample });
  await card(first).waitFor();
  await button("Workspace options").click();
  await key("Tab");
  assert.ok(await page.evaluate(() => !!document.activeElement.closest(".filter")));
  await key("Escape");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Workspace options");
  await key("Meta+,");
  assert.ok(await page.evaluate(() => !!document.activeElement.closest(".settings-panel")));
  await key("Escape");
  await page.locator(".space-picker").click();
  await key("Shift+Tab");
  await key("Shift+Tab");
  assert.ok(await page.evaluate(() => !!document.activeElement.closest("dialog")));
  await page.getByLabel("New Space name").fill("筆記 서울");
  await button("Create").click();
  await page.locator(".space-picker").filter({hasText:"筆記 서울"}).waitFor();
  await page.locator(".capture:enabled").click();
  await field.fill("Isolated note");
  await key("Shift+Enter");
  await page.locator(".glassnote").filter({hasText:"Isolated note"}).waitFor();
  assert.deepEqual(await stored(), sample);
  await page.reload();
  await page.locator(".glassnote").filter({hasText:"Isolated note"}).waitFor();
  assert.equal(await page.locator(".glassnote").count(), 1);
  await page.locator(".space-picker").click();
  await page.locator(".space-result").filter({hasText:/^Space$/}).click();
  await card(second).waitFor();
  assert.deepEqual(await stored(), sample);
});

it("handles filtered captures, recent notes, query cancellation and exact snippets", async t => {
  const files = {...sample, "2026-12-01@3": "Paragraph. ".repeat(280) + "Q4-8813S"};
  const { page, key, button, field, card } = await open(t, {files, fallback:true});
  await card(first).waitFor();
  await button("Workspace options").click();
  await page.getByLabel("Notes", {exact:true}).uncheck();
  await key("Escape");
  assert.equal(await page.locator(".glassnote").count(), 0);
  await button("Write a note").click();
  await field.fill("Fresh capture");
  await key("Shift+Enter");
  await page.locator(".glassnote").filter({hasText:"Fresh capture"}).waitFor();
  await key("Meta+f");
  const firstResult = page.getByRole("option").first();
  assert.match(await firstResult.innerText(), /Fresh capture/);
  const input = page.getByRole("combobox");
  await input.fill("Markov");
  await input.fill("Q4-8813S");
  await firstResult.locator("mark").waitFor();
  assert.equal(await firstResult.locator("mark").innerText(), "Q4-8813S");
  await key("ArrowDown");
  assert.equal(await input.getAttribute("aria-activedescendant"), "match-1");
  await key("Escape");
  await key("Meta+f");
  assert.equal(await input.inputValue(), "");
});

it("prevents embedded remote requests and preserves task Markdown in nested lists", async t => {
  const files = {...sample, [second]: sample[second] + "\n\n![blocked](https://image.invalid/remote)"};
  const {page, card, stored} = await open(t, {files});
  await card(second).click();
  const boxes = page.locator(".paper-text input[type=checkbox]");
  assert.equal(await boxes.count(), 2);
  await boxes.nth(1).click();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-days"))[id].includes("- [ ] Review notes"), second);
  assert.equal((await stored())[second], files[second].replace("[x]", "[ ]"));
});

it("follows a wikilink and its backlink, preserving the viewer history", async t => {
  const {page, card, button, stored} = await open(t, {files:sample});
  await card(first).click();
  await button("the lecture").click();
  await page.getByRole("heading", {name:"Markov chains"}).waitFor();
  await page.getByRole("button", {name:/^back( to previous note)?$/i}).click();
  await page.getByRole("heading", {name:"Research notes"}).waitFor();
  await button("the lecture").click();
  await page.locator(".paper-backlinks button").click();
  await page.getByRole("heading", {name:"Research notes"}).waitFor();
  assert.equal(await page.locator(".paper-link").count(), 1);
  assert.deepEqual(await stored(), sample);
});

it("archives reversibly, including the final note, without modifying Markdown", async t => {
  const files = {[first]:"Keep the original"};
  const {page, card, button, stored} = await open(t, {files, fallback:true});
  await card(first).click();
  await button("Archive note").click();
  await button("Undo").click();
  await card(first).click();
  await button("Archive note").click();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].archivedAt > 0, first);
  await page.reload();
  await button("View archived notes (1)").click();
  await page.locator(".archive summary").click();
  assert.equal(await page.locator(".archive pre").innerText(), files[first]);
  await button("Restore").click();
  await card(first).waitFor();
  assert.deepEqual(await stored(), files);
});

it("survives a failed note save and retries without duplicate captures", async t => {
  const {page, field, key, stored, backups} = await open(t, {init: () => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "lattice-days" && !window.retry) throw Error("Synthetic quota failure");
      return set.call(this, key, value);
    };
  }});
  await key("Enter");
  await field.fill("Keep this text");
  await key("Shift+Enter");
  await page.getByText(/Synthetic quota failure/).first().waitFor();
  assert.equal(await field.inputValue(), "Keep this text");
  assert.equal(await page.locator("[data-draft-unsafe]").count(),1);
  assert.equal(await backups(), 1);
  await page.evaluate(() => { window.retry = true; });
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.deepEqual(Object.values(await stored()), ["Keep this text"]);
  assert.equal(await backups(), 0);
});

it("keeps layout conflicts visible and protects unsaved pin changes from accidental reload", async t => {
  const {page, card, button, stored} = await open(t, {files:sample, fallback:true});
  await card(first).waitFor();
  await page.waitForFunction(() => localStorage.getItem("lattice-layout:"));
  const external = await page.evaluate(() => {
    const key = "lattice-layout:";
    const raw = localStorage.getItem(key) + "\n";
    localStorage.setItem(key, raw);
    return raw;
  });
  const box = await card(first).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+70, y-23, {steps:5});
  await page.mouse.up();
  await page.getByText(/Pin and archive changes not saved/).waitFor();
  await button("Reload").click();
  await page.getByRole("dialog", {name:"Reload saved positions?"}).waitFor();
  await button("Cancel").click();
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-layout:")), external);
  assert.deepEqual(await stored(), sample);
});

it("checks the live Space snapshot before an erase and keeps other Spaces intact", async t => {
  const other = { [second]:"Independent" };
  const {page, button, stored, card} = await open(t, {files:sample, extra:{
    "lattice-spaces:": JSON.stringify([["Other", "other"]]),
    "lattice-notes:other": JSON.stringify(other),
  }, fallback:true});
  await card(first).waitFor();
  await button("Settings").click();
  await page.locator(".erase-trigger").click();
  await button("Cancel").click();
  assert.deepEqual(await stored(), sample);
  await page.locator(".erase-trigger").click();
  await page.evaluate(id => {
    const files = JSON.parse(localStorage.getItem("lattice-days"));
    files[id] = "Changed after confirmation opened";
    localStorage.setItem("lattice-days", JSON.stringify(files));
  }, first);
  await button("Erase all notes").click();
  await page.locator(".erase-dialog [role='alert']").waitFor();
  assert.match((await stored())[first], /Changed after/);
  await page.reload();
  await card(first).waitFor();
  await button("Settings").click();
  await page.locator(".erase-trigger").click();
  await button("Erase all notes").click();
  await page.getByText("Your first note starts here").waitFor();
  assert.deepEqual(await stored(), {});
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("lattice-notes:other"))), other);
});
it("keeps in-place saves editable, protects new drafts across recovery, and confirms dirty navigation", async t => {
  const {page, field, button, card, key, stored, backups} = await open(t,{files:sample, fallback:true});
  await card(first).click();
  await key("Meta+e");
  assert.ok(await field.isVisible());
  await field.fill("First local revision [[Markov chains|next]]");
  await key("Meta+s");
  await page.getByText("Saved locally", {exact:true}).waitFor();
  assert.equal((await stored())[first],"First local revision [[Markov chains|next]]");
  assert.equal(await backups(),0);
  assert.ok(await field.isVisible());
  await field.fill("Second revision [[Markov chains|next]]");
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(),"Second revision [[Markov chains|next]]");
  await key("Meta+e");
  await button("next").click();
  await button("Keep writing").click();
  assert.equal(await backups(),1);
  await button("next").click();
  await page.getByRole("alertdialog").getByRole("button",{name:"Save note"}).click();
  await page.getByRole("heading",{name:"Markov chains"}).waitFor();
  assert.equal((await stored())[first],"Second revision [[Markov chains|next]]");
  assert.equal(await backups(),0);
  await key("Meta+[");
  await button("next").waitFor();
});

it("shows failed recovery storage without blocking a manual save", async t => {
  const {page, field, key, button, stored} = await open(t,{fallback:true,init: () => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith("lattice-draft:")) throw Error("No recovery storage");
      return set.call(this, key, value);
    };
  }});
  await key("Enter");
  await field.fill("Protect this note");
  await page.locator("[data-draft-unsafe]").waitFor();
  await page.getByText(/draft recovery is unavailable/i).waitFor();
  await key("Meta+s");
  await page.getByText("Saved locally",{exact:true}).waitFor();
  assert.deepEqual(Object.values(await stored()), ["Protect this note"]);
  assert.equal(await page.locator("[data-draft-unsafe]").count(),0);
  await button("Close note").click();
});

it("allows confirmation only for deliberate web and plain email links", async t => {
  const files = {[first]: [
    "[site](https://example.test/path) and [mail](mailto:test@example.test)",
    "[bad](javascript:alert(1)) [other](file:///tmp/abc) [leak](//example.test/a)",
    "[user](https://foo:bar@example.test) [unsafe](mailto:a@test.invalid?body=secret)",
    "![hidden](https://tracker.invalid/image) <img src='https://tracker.invalid/raw' />",
  ].join("\n\n")};
  const {page,card,button,key} = await open(t,{files,fallback:true});
  await card(first).click();
  assert.equal(await page.locator(".paper-text img").count(),0);
  assert.equal(await page.locator(".paper-text a").count(),0);
  assert.equal(await page.locator(".paper-text button").count(),2);
  await button("site").click();
  const link = page.getByRole("link",{name:"Open link"});
  assert.equal(await link.getAttribute("href"), "https://example.test/path");
  assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
  await key("Escape");
  await button("mail").click();
  assert.equal(await link.getAttribute("href"), "mailto:test@example.test");
  await button("Cancel").click();
  assert.ok(await button("Edit Markdown").isVisible());
});

it("narrows quoted searches to exact text and opens a quick Enter only for the current query", async t => {
  const {page, key, card} = await open(t, {files:sample, fallback:true});
  await card(first).waitFor();
  await key("Meta+k");
  const input = page.getByRole("combobox");
  await input.fill('“the lecture”');
  const options = page.getByRole("option");
  assert.equal(await options.count(),1);
  assert.equal(await options.first().locator("mark").innerText(), "the lecture");
  await input.fill('"nothing like this"');
  await page.getByText("No text matches").waitFor();
  await key("Enter");
  assert.equal(await page.locator(".paper-backdrop").count(), 0);
  await input.fill("Prove recurrence");
  await key("Enter");
  await page.getByRole("heading", {name:"Markov chains"}).waitFor();
});

it("stays usable through a stalled model and a Space switch before initialization", async t => {
  const isolated = "2026-12-02@7";
  const {page, button, key, stored, card} = await open(t, {files:sample, extra:{
    "lattice-spaces:": JSON.stringify([["Other", "other"]]),
    "lattice-notes:other": JSON.stringify({[isolated]:"Only in the other Space"}),
  }, init: () => {
    // Hold worker initialization at a deliberate barrier. No timers required.
    window.Worker = class {
      constructor() { window.releaseModel = () => this.onmessage({data:{type:"unavailable"}}); }
      postMessage() {}
      terminate() {}
    };
  }});
  await button("Browse recent notes").click();
  const query = page.getByRole("combobox");
  await query.fill("Prove recurrence");
  await page.getByText("Text · indexing").waitFor();
  await key("Enter");
  await page.getByRole("heading", {name:"Markov chains"}).waitFor();
  await key("Escape");
  await page.locator(".space-picker").click();
  await page.locator(".space-result").filter({hasText:"Other"}).click();
  await button("Browse recent notes").waitFor();
  await page.waitForFunction(() => typeof window.releaseModel === "function");
  await page.evaluate(() => window.releaseModel());
  await card(isolated).waitFor();
  assert.equal(await page.locator(".glassnote").count(), 1);
  assert.equal(await card(first).count(), 0);
  assert.deepEqual(await stored(), sample);
});

it("continues lists, leaves fenced code alone and keeps emphasis and task edits undoable", async t => {
  const {page, field, button, key, stored} = await open(t,{fallback:true});
  const undo = process.platform === "darwin" ? "Meta+z" : "Control+z";
  await key("Meta+n");
  await field.fill("- [x] Pack for Seoul");
  await key("Enter");
  assert.equal(await field.inputValue(), "- [x] Pack for Seoul\n- [ ] ");
  await key("Enter");
  assert.equal(await field.inputValue(), "- [x] Pack for Seoul\n\n");
  await page.keyboard.insertText("08. 臺北");
  await key("Enter");
  assert.match(await field.inputValue(), /08. 臺北\n09\. $/);
  await field.fill("```text\n- sample");
  await key("Enter");
  assert.equal(await field.inputValue(), "```text\n- sample\n");
  await field.fill("- [ ] Meeting");
  await field.evaluate(el => el.setSelectionRange(6,13,"backward"));
  await key("Meta+b");
  assert.equal(await field.inputValue(), "- [ ] **Meeting**");
  assert.deepEqual(await field.evaluate(el => [el.selectionStart,el.selectionEnd]),[8,15]);
  await key(undo);
  assert.equal(await field.inputValue(), "- [ ] Meeting");
  await button("Mark complete").click();
  assert.equal(await field.inputValue(), "- [x] Meeting");
  await key(undo);
  assert.equal(await field.inputValue(), "- [ ] Meeting");
  await field.evaluate(el => el.setSelectionRange(6,13));
  await key("Meta+i");
  await key("Meta+e");
  await page.locator(".paper-text em").filter({hasText:"Meeting"}).waitFor();
  await key("Shift+Enter");
  await field.waitFor({state:"detached"});
  assert.deepEqual(Object.values(await stored()), ["- [ ] _Meeting_"]);
});

it("supports keyboard pin and release and skips composition and modified shortcuts", async t => {
  const {page, card, key} = await open(t,{files:sample, fallback:true});
  const el = card(first);
  await el.focus();
  await el.dispatchEvent("keydown", {key:"p", isComposing:true, keyCode:229});
  await key("Shift+p");
  assert.equal(await el.evaluate(node => node.classList.contains("pinned")), false);
  await key("p");
  await page.locator(".glassnote.pinned").waitFor();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].pinned, first);
  await page.reload();
  await page.locator(".glassnote.pinned").waitFor();
  await el.focus();
  await key("p");
  await page.locator(".glassnote.pinned").waitFor({state:"hidden"});
  await key("Enter");
  await page.getByRole("heading", {name:"Research notes"}).waitFor();
});

it("restores a committed graph without repeating inference or rewriting the unchanged cache", async t => {
  const {page, card, key} = await open(t, {files:sample, init: () => {
    const put = IDBObjectStore.prototype.put;
    window.puts = 0;
    window.embeds = 0;
    IDBObjectStore.prototype.put = function(...args) {
      window.puts++;
      return put.apply(this,args);
    };
    window.Worker = class {
      postMessage({type, modelId, id, texts}) {
        if (type === "init") {
          window.startLocalModel = () => this.onmessage({data:{type:"ready",modelId}});
          if (!sessionStorage.hold) window.startLocalModel();
        } else {
          window.embeds += texts.length;
          this.onmessage({data:{type:"result",id,vectors:texts.map(() => [1,...Array(383).fill(0)])}});
        }
      }
      terminate() {}
    };
  }});
  await card(first).waitFor();
  await page.waitForFunction(() => window.puts > 0);
  const count = await page.evaluate(async () => {
    sessionStorage.hold = "true";
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open("lattice-cache");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const rows = await new Promise((resolve, reject) => {
      const read = db.transaction("semantic-cache").objectStore("semantic-cache").getAll();
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
    db.close();
    return Object.keys(JSON.parse(rows[0]).entries).length;
  });
  assert.equal(count, 2);
  await page.reload();
  await card(second).waitFor();
  await page.getByText("Starting local search…").waitFor();
  await key("Meta+f");
  await page.getByRole("combobox").fill("recurrence");
  await page.getByText("Text · indexing").waitFor();
  await key("Escape");
  await page.evaluate(() => window.startLocalModel());
  await page.getByText("Starting local search…").waitFor({state:"hidden"});
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(180); // Give the 100 ms coalescing timer an opportunity to fire.
  assert.deepEqual(await page.evaluate(() => [window.embeds, window.puts]), [0, 0]);
});

it("allows text while a query stalls and rebuilds a coherent fallback after a fatal worker error", async t => {
  const {page, card, key, button} = await open(t, {files:sample, init: () => {
    window.Worker = class {
      postMessage({type, modelId, id, texts}) {
        if (type === "init") {
          this.onmessage({data:{type:"ready",modelId}});
        } else if (texts[0] === "Prove recurrence") {
          window.failWorker = () => this.onmessageerror();
        } else {
          this.onmessage({data:{type:"result",id,vectors:texts.map(() => [1,...Array(383).fill(0)])}});
        }
      }
      terminate() {}
    };
  }});
  await card(second).waitFor();
  await key("Meta+f");
  const field = page.getByRole("combobox");
  await field.fill("Prove recurrence");
  await key("Enter");
  await page.getByText("Text only").waitFor();
  assert.equal(await page.getByRole("option").count(), 1);
  await page.evaluate(() => window.failWorker());
  await page.getByText("Relevance", {exact:true}).waitFor();
  await page.locator(".search-score").first().waitFor();
  assert.equal(await page.locator(".paper-backdrop").count(),0);
  assert.equal(await page.getByRole("option").count(), 2);
  await key("Escape");
  await button("Workspace options").click();
  assert.match(await page.locator(".engine-meta").innerText(), /local-hybrid-v2/);
});

it("completes explicit local links, handles duplicate titles and keeps Escape and IME safe", async t => {
  const files = {...sample, "2026-12-01@3":"# Markov chains\n\nAnother lecture"};
  const {page, key, field, button, stored} = await open(t,{files, fallback:true});
  await key("Meta+n");
  const list = page.getByRole("listbox", {name:"Link to a note"});
  await field.fill("See [[Mar");
  await list.waitFor();
  assert.equal(await list.getByRole("option").count(),2);
  await key("Escape");
  assert.ok(await field.isVisible());
  assert.equal(await list.count(),0);
  await field.fill("See [[Mark");
  await list.waitFor();
  await field.dispatchEvent("compositionstart", {data:"中"});
  await field.dispatchEvent("keydown", {key:"Enter", keyCode:229, isComposing:true});
  await field.dispatchEvent("compositionend", {data:"中"});
  assert.equal(await field.inputValue(), "See [[Mark");
  await field.fill("See [[Mar");
  await key("ArrowDown");
  assert.equal(await field.getAttribute("aria-activedescendant"),"link-choice-1");
  await key("Enter");
  assert.equal(await field.inputValue(), "See [[2026-12-01@2|Markov chains]]");
  await key("Meta+e");
  await button("Markov chains").click();
  await page.getByRole("alertdialog").getByRole("button",{name:"Save note"}).click();
  await page.getByRole("checkbox",{name:"Prove recurrence"}).waitFor();
  assert.ok(Object.values(await stored()).includes("See [[2026-12-01@2|Markov chains]]"));
  await page.getByLabel("Backlinks").getByRole("button", { name: "See Markov chains", exact: true }).waitFor();
  await key("Escape");
  await page.getByRole("button", { name:"See Markov chains", exact:true }).waitFor();
  await key("Meta+f");
  await page.getByRole("combobox").fill('"See Markov chains"');
  await page.getByRole("option").getByText("See Markov chains", {exact:true}).waitFor();
  await page.getByRole("combobox").fill('"2026-12-01@2"');
  await page.getByRole("option").locator("mark").filter({hasText:"2026-12-01@2"}).waitFor();
});

it("resumes link choices after the last IME input, without accepting the composition key", async t => {
  const files = { [first]: "# 서울 자전거", [second]: "# 臺北 여행" };
  const { page, field, key, stored } = await open(t, { files, fallback: true });
  const cdp = await page.context().newCDPSession(page);
  await key("Meta+n");
  const list = page.getByRole("listbox", { name: "Link to a note" });
  for (const [text, id] of [["서울", first], ["臺北", second]]) {
    await field.fill("Read [[");
    await list.waitFor();
    await cdp.send("Input.imeSetComposition", { text, selectionStart: 2, selectionEnd: 2 });
    assert.equal(await list.count(), 0);
    await field.dispatchEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, shiftKey: true });
    // Chromium can dispatch the final input before compositionend.
    await cdp.send("Input.insertText", { text });
    assert.equal(await field.inputValue(), "Read [[" + text);
    assert.deepEqual(await stored(), files);
    await list.waitFor();
    assert.equal(await list.getByRole("option").count(), 1);
    await key("Tab");
    assert.equal(await field.inputValue(), "Read [[" + id + "|" + files[id].slice(2) + "]]");
  }
  await cdp.detach();
});

it("does not send a completed or legacy link to a sibling after archive, reload or restore", async t => {
  const legacy = "2026-12-01@3";
  const files = { [first]: "# Budget", [second]: "# Budget cuts", [legacy]: "# Earlier\n\n[[Budget]]" };
  const {page, field, button, card, key, stored} = await open(t, {files, fallback:true});
  await key("Meta+n");
  await field.fill("# Meeting notes\n\nSee [[Budget");
  await page.getByRole("listbox", {name:"Link to a note"}).waitFor();
  await key("Enter");
  assert.equal(await field.inputValue(), "# Meeting notes\n\nSee [[" + first + "|Budget]]");
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  const saved = await stored();
  const id = Object.keys(saved).find(key => !(key in files));
  const backlinks = page.locator(".paper-backlinks button");
  const explicit = page.locator(".threads > g > line:not(.king-thread)");
  await card(id).click();
  await page.locator(".paper-text .paper-link").click();
  await page.getByRole("heading", {name:"Budget", exact:true}).waitFor();
  assert.deepEqual((await backlinks.allTextContents()).sort(), ["Earlier", "Meeting notes"]);
  await button("Archive note").click();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].archivedAt, first);
  for (const source of [id, legacy]) {
    if (source === legacy) await page.reload();
    await card(source).click();
    assert.equal(await page.locator(".paper-text .paper-link").count(), 0);
    assert.equal(await page.locator(".paper-text span[title='Linked note is archived']").textContent(), "Budget");
    assert.equal(await explicit.count(), 0);
    await key("Escape");
  }
  await card(second).click();
  assert.equal(await backlinks.count(), 0);
  await key("Escape");
  await button("Workspace options").click();
  await button("Archived notes (1)").click();
  await button("Restore").click();
  await card(id).click();
  await explicit.waitFor({state:"attached"});
  await page.locator(".paper-text .paper-link").click();
  assert.deepEqual((await backlinks.allTextContents()).sort(), ["Earlier", "Meeting notes"]);
  assert.deepEqual(await stored(), saved);
});

it("keeps opposite inequalities distinct and literal aliases clickable beside other table cells", async t => {
  const files = {
    [first]: "# x < 2", [second]: "# x > 2", "2026-12-01@3": "# P(A|B)",
    "2026-12-01@4": "# `MyClass.__init__ [Q1]`", "2026-12-01@5": "# `~~old~~`",
    "2026-12-01@6": "# 2*x", "2026-12-01@7": "# 4*y", "2026-12-01@8": "# U~N(0,1)",
  };
  const { page, key, field, card, stored } = await open(t, { files, fallback: true });
  await key("Meta+n");
  await field.fill("# Cases\n\n[[" + first + "|Earlier, café!]]");
  const table = "\n\n| Odds | Name | Version | Owner |\n|---|---|---|---|\n| ";
  const pairs = ["\n\n[[x <", " or [[x >", "\n\n[[2*", " and [[4*",
    " compared to 6*z\n\n[[U~", " and V~N(0,1)\n\n[[P(A"];
  for (const prefix of [...pairs, table + "[[P(A", " | [[MyClass", " | [[~~old"]) {
    await page.keyboard.insertText(prefix);
    await page.getByRole("listbox", { name: "Link to a note" }).waitFor();
    await key("Tab");
  }
  await page.keyboard.insertText(" | Vera |");
  await key("Meta+e");
  const links = page.locator(".paper-text .paper-link");
  const cells = ["P(A｜B)", "MyClass.＿＿init＿＿ ［Q1］", "～～old～～"];
  const expected = ["Earlier, café!", "x < 2", "x > 2", "2＊x", "4＊y", "U～N(0,1)", "P(A|B)", ...cells];
  await links.first().waitFor();
  assert.deepEqual(await links.allTextContents(), expected);
  assert.equal(await page.locator(".paper-text em, .paper-text del").count(), 0);
  assert.deepEqual(await page.locator(".paper-text td").allTextContents(), [...cells, "Vera"]);
  await links.filter({ hasText: "x > 2" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save note" }).click();
  await page.getByRole("heading", { name: "x > 2", exact: true }).waitFor();
  const source = Object.keys(await stored()).find(id => !(id in files));
  await page.reload();
  await card(source).click();
  assert.deepEqual(await links.allTextContents(), expected);
  await links.filter({ hasText: "P(A｜B)" }).click();
  await page.getByRole("heading", { name: "P(A|B)", exact: true }).waitFor();
  await page.getByLabel("Backlinks").getByRole("button", { name: "Cases" }).waitFor();
});

it("inserts title links by click as a single undoable edit and skips code", async t => {
  const {page, key, field} = await open(t,{files:sample, fallback:true});
  await key("Meta+n");
  const list = page.getByRole("listbox", {name:"Link to a note"});
  await field.fill("```\n[[Mar");
  assert.equal(await list.count(),0);
  await field.fill("Look at [[Res");
  await list.getByRole("option").first().click();
  assert.equal(await field.inputValue(),"Look at [[" + first + "|Research notes]]");
  await key(process.platform === "darwin" ? "Meta+z" : "Control+z");
  assert.equal(await field.inputValue(),"Look at [[Res");
});

it("keeps the link picker inside a short scrolled editor", async t => {
  const {page, field, key} = await open(t,{files:sample, fallback:true});
  await key("Meta+n");
  await field.fill("One sentence.\n".repeat(90) + "See ");
  await page.keyboard.type("[[");
  const menu = page.getByRole("listbox", {name:"Link to a note"});
  await menu.waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  const rect = await menu.boundingBox();
  const source = await field.boundingBox();
  assert.ok(rect && rect.y >= source.y && rect.y + rect.height <= source.y + source.height);
  await page.keyboard.type("Res");
  await key("Tab");
  assert.match(await field.inputValue(), /\[\[2026-12-01@1\|Research notes\]\]$/);
});

it("keeps the caret visible when an accepted alias wraps below the last line", async t => {
  const id = "2026-12-01@3c0f246b-e960-4eb1-a3d3-f1d4e849480d";
  const files = { [id]: "# Transportation and logistics weekly report with additional notes in transit" };
  const { page, key, field } = await open(t, { files, fallback: true });
  await key("Meta+n");
  await field.fill("One sentence.\n".repeat(90) + "Return to this report for details. See ");
  await page.keyboard.type("[[Tra");
  const before = await field.inputValue();
  await key("Tab");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const { distance, line, last } = await field.evaluate(el => {
    const style = getComputedStyle(el);
    return {
      distance: el.scrollHeight - el.scrollTop - el.clientHeight - parseFloat(style.paddingBottom),
      line: parseFloat(style.lineHeight), last: el.selectionStart === el.value.length,
    };
  });
  assert.ok((await field.inputValue()).includes("[[" + id + "|"));
  assert.ok(last && distance < line / 2, "the final line must be visible before typing again");
  await key(process.platform === "darwin" ? "Meta+z" : "Control+z");
  assert.equal(await field.inputValue(), before);
});

it("shows the first saved notes immediately while inference starts, preserving a pin", async t => {
  const {page, key, field, stored, card} = await open(t, {init: () => {
    window.Worker = class {
      constructor() { window.finishStarting = () => this.onmessage({data:{type:"unavailable"}}); }
      postMessage() {}
      terminate() {}
    };
  }});
  for (const text of ["First new idea", "Second new idea"]) {
    await key("Meta+n");
    await field.fill(text);
    await key("Shift+Enter");
    await page.locator(".glassnote").filter({hasText:text}).waitFor({timeout:1500});
  }
  const [id] = Object.keys(await stored());
  await card(id).focus();
  await key("p");
  await card(id).locator(".pin-dot").waitFor();
  await page.getByText("Indexing notes…").waitFor();
  await page.evaluate(() => window.finishStarting());
  await page.getByText("Indexing notes…").waitFor({state:"hidden"});
  await card(id).locator(".pin-dot").waitFor();
  assert.equal(await page.locator(".glassnote").count(), 2);
});

it("restores a manually adjusted view per Space without saving search previews or overriding Fit", async t => {
  const {page, card, button, key} = await open(t, {files:{[first]:"One card"}, fallback:true, extra:{
    "lattice-spaces:": JSON.stringify([["Other", "second"]]),
    "lattice-notes:second": JSON.stringify({[first]:"Other card"}),
  }});
  const rect = () => card(first).boundingBox();
  const space = async name => {
    await page.locator(".space-picker").click();
    await page.locator(".space-result").filter({hasText:new RegExp("^"+name+"$")}).click();
    await card(first).filter({hasText: name === "Other" ? "Other card" : "One card"}).waitFor();
  };
  const center = box => [box.x + box.width / 2, box.y + box.height / 2].map(Math.round);
  await card(first).waitFor();
  const initial = await rect();
  await page.mouse.move(40,100);
  await page.mouse.down();
  await page.mouse.move(136,126,{steps:4});
  await page.mouse.up();
  await page.mouse.move(425,280);
  await page.mouse.wheel(0,-145);
  await page.waitForFunction(width => document.querySelector(".glassnote").getBoundingClientRect().width > width+5,initial.width);
  const adjusted = await rect();
  assert.notDeepEqual(center(adjusted), center(initial));
  await space("Other");
  assert.deepEqual(center(await rect()), center(initial));
  await space("Space");
  assert.deepEqual(center(await rect()), center(adjusted));
  assert.ok(Math.abs((await rect()).width - adjusted.width) < 1);
  await key("Meta+f");
  await page.getByRole("combobox").fill('"one"');
  await page.locator(".search-focus").waitFor();
  await page.reload();
  await card(first).waitFor();
  assert.deepEqual(center(await rect()), center(adjusted));
  await button("Fit all notes").click();
  await page.reload();
  await card(first).waitFor();
  assert.deepEqual(center(await rect()), center(initial));
});

it("requests literal Markdown input and preserves intentional Unicode punctuation and ASCII", async t => {
  const {field, key, stored} = await open(t, {fallback:true});
  await key("Enter");
  assert.equal(await field.evaluate(el => el.spellcheck), false);
  assert.equal(await field.getAttribute("autocorrect"), "off");
  assert.equal(await field.getAttribute("autocapitalize"), "off");
  const source = 'draft -- "quoted"\n\n“意圖” — 서울\n\n| a | b |\n| --- | --- |\n| 1 | 2 |';
  await field.fill(source);
  await key("Meta+e");
  await key("Meta+e");
  assert.equal(await field.inputValue(),source);
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.deepEqual(Object.values(await stored()),[source]);
});

it("opens a tail match in context, follows links both ways and returns to the selected result", async t => {
  const files = {
    [first]: "# Log\n\n" + "A paragraph.\n\n".repeat(50) + "**ID[5]+** [[Lecture]]\n\n" + "Later.\n\n".repeat(18),
    [second]: "# Lecture\n\nID[5]+ has two references.\n\n" + "Page.\n\n".repeat(42),
  };
  const {page, key, button, card, stored} = await open(t, {files,fallback:true});
  await card(first).waitFor();
  await key("Meta+f");
  const box = page.getByRole("combobox");
  await box.fill('"id[5]+"');
  await key("ArrowDown");
  assert.equal(await box.getAttribute("aria-activedescendant"), "match-1");
  await key("Enter");
  const article = page.locator(".paper-text");
  const mark = article.locator("mark");
  await mark.waitFor({timeout:2000});
  assert.equal(await mark.textContent(), "ID[5]+");
  const inside = await mark.evaluate(el => {
    const paper = el.closest("article").getBoundingClientRect();
    const hit = el.getBoundingClientRect();
    return hit.top > paper.top && hit.bottom < paper.bottom;
  });
  assert.ok(inside);
  const position = () => article.evaluate(el => el.scrollTop);
  const before = await position();
  assert.ok(before > 300);
  await button("Lecture").click();
  await page.getByRole("heading",{name:"Lecture"}).waitFor();
  assert.equal(await mark.count(),0);
  await article.evaluate(el => {el.scrollTop = 234;});
  await key("Meta+[");
  await page.getByRole("heading",{name:"Log"}).waitFor();
  assert.equal(await position(),before);
  await button("Forward").click();
  await page.getByRole("heading",{name:"Lecture"}).waitFor();
  assert.equal(await position(),234);
  await button("Back").click();
  await button("Back to results").click();
  assert.equal(await box.inputValue(),'"id[5]+"');
  assert.equal(await box.getAttribute("aria-activedescendant"),"match-1");
  await key("Escape");
  await key("Meta+f");
  assert.equal(await box.inputValue(),"");
  assert.deepEqual(await stored(),files);
});

it("restores a selected semantic result and forgets the query on ordinary close", async t => {
  const {page, key, card, button} = await open(t, {files:sample, fallback:true});
  await card(first).waitFor();
  await key("Meta+k");
  const box = page.getByRole("combobox");
  await box.fill("Markov");
  await page.getByRole("option").first().waitFor();
  await key("ArrowDown");
  await key("Enter");
  await button("Back to results").click();
  await page.getByRole("option").first().waitFor();
  assert.equal(await box.inputValue(),"Markov");
  assert.equal(await box.getAttribute("aria-activedescendant"),"match-1");
  await key("Enter");
  await button("Close note").click();
  await key("Meta+f");
  assert.equal(await box.inputValue(),"");
});

it("navigates by card direction, zooms, fits and explains shortcuts without intercepting text", async t => {
  const files = {[first]:"West",[second]:"East","2026-12-01@3":"Above"};
  const notes = Object.fromEntries(Object.keys(files).map((id,i) => [id,{
    id, date:"2026-12-01", pinned:true, x:[-140,140,0][i], y:[0,0,140][i],
    // Numbered document IDs carry the initial no-scratchpad fingerprint.
    captureOrder:i+1, createdAt:1,updatedAt:1, legacyLineHash:"cbf29ce484222325", legacyOverride:true,
  }]));
  const layout = JSON.stringify({version:1,nextCaptureOrder:4,notes});
  const {page, card, key, button, field} = await open(t, {files, fallback:true, extra:{"lattice-layout:":layout}});
  await card(first).focus();
  await key("ArrowRight");
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.noteId),second);
  await key("ArrowUp");
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.noteId),"2026-12-01@3");
  await key("Enter");
  await page.getByRole("article").getByText("Above").waitFor();
  await key("Escape");
  const initial = await card(first).boundingBox();
  await key("Meta+=");
  assert.ok((await card(first).boundingBox()).width > initial.width);
  await key("Meta+-");
  await key("Meta+0");
  assert.equal((await card(first).boundingBox()).width, initial.width);
  await key("Shift+/");
  const guide = page.getByRole("dialog",{name:"Keyboard shortcuts"});
  await guide.waitFor();
  assert.equal(await guide.locator("dl > div").filter({hasText:"Undo archive or Auto place"}).locator("kbd").innerText(),"⌘ Z");
  const writing = guide.locator("section").filter({hasText:"Reading and writing"});
  assert.equal(await writing.locator("dl > div").filter({hasText:"Search this Space"}).locator("kbd").innerText(),"⌘ K");
  assert.equal(await guide.evaluate(el => el.scrollHeight <= el.clientHeight),true);
  await key("Tab");
  assert.ok(await button("Close shortcuts").evaluate(el => document.activeElement === el));
  await key("Escape");
  await button("Workspace options").click();
  await page.getByRole("button", {name:/Keyboard shortcuts/}).click();
  await guide.waitFor();
  await key("Escape");
  await key("Meta+n");
  await page.keyboard.type("What?");
  assert.equal(await guide.count(),0);
  assert.equal(await field.inputValue(),"What?");
  assert.equal(await page.evaluate(()=>localStorage.getItem("lattice-layout:")),layout);
});

it("opens a known title before a reference including when Enter precedes the debounce", async t => {
  const files = {
    [first]: "# Random walks\n\nHow often does the walker return to the origin?\n\nSee [[Markov chains]] for the seminar.",
    [second]: "# Markov chains\n\nLong-run behavior and transition probabilities.\n\n- [ ] Draw a transition diagram\n- [x] Review the recurrence proof",
  };
  const {page, card, key, button} = await open(t, {files, fallback:true});
  await card(first).waitFor();
  await key("Meta+f");
  const input = page.getByRole("combobox");
  await input.fill("markov chains");
  await key("Enter");
  await page.getByRole("heading", {name:"Markov chains"}).waitFor();
  await button("Back to results").click();
  const title = page.getByRole("option").first();
  await title.getByText("Title").waitFor();
  await card(second).and(page.locator(".search-focus")).waitFor();
  await input.fill('"Markov chains"');
  await page.getByText("Exact text").waitFor();
  assert.equal(await page.getByRole("option").count(),2);
  assert.equal(await page.locator(".search-score").count(),0);
});

it("opens interrupted titles with Enter but leaves complete words and quotes alone", async t => {
  const files = {
    [first]: "# Packing\n\nBring the bud vase to the hotel in Budapest.",
    [second]: "# Budapest\n\nLocal transit guide",
  };
  const {page, card, key, button} = await open(t, {files, fallback:true});
  await card(first).waitFor();
  await key("Meta+f");
  const input = page.getByRole("combobox");
  await input.fill("budapes");
  await key("Enter");
  await page.getByRole("heading", {name:"Budapest"}).waitFor();
  await button("Back to results").click();
  await page.getByRole("option").first().getByText("Title").waitFor();
  await input.fill('"budapes"');
  await page.getByText("Exact text").waitFor();
  assert.equal(await page.getByRole("option").count(), 2);
  assert.equal(await page.locator(".search-score").count(), 0);
  await input.fill("bud");
  await key("Enter");
  await page.getByRole("heading", {name:"Packing"}).waitFor();
});

it("undoes Auto place without moving a hidden pin or overwriting later manual changes", async t => {
  const third = "2026-12-01@3";
  const files = {[first]:"Research",[second]:"Seminar",[third]:"- [ ] Book a room"};
  const notes = Object.fromEntries(Object.keys(files).map((id,i) => [id,{
    id, date:"2026-12-01", pinned:true, x:[-1300.01,1250.456,60.1][i], y:[240.2,160.3,-240.4][i],
    // Numbered document IDs carry the initial no-scratchpad fingerprint.
    captureOrder:i+1, createdAt:1,updatedAt:1, legacyLineHash:"cbf29ce484222325", legacyOverride:true,
  }]));
  const layout = JSON.stringify({version:1,nextCaptureOrder:4,notes});
  const {page, key, button, card, stored} = await open(t, {files, fallback:true, extra:{"lattice-layout:":layout}});
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("lattice-layout:")).notes);
  const positions = source => Object.values(source).map(({x,y}) => [x,y]);
  await card(first).waitFor();
  await button("Workspace options").click();
  await page.getByRole("checkbox",{name:"Tasks",exact:true}).uncheck();
  await key("Escape");
  await card(third).waitFor({state:"hidden"});
  await button("Auto place").click();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].updatedAt !== 1, first);
  const placed = await saved();
  assert.notDeepEqual(positions(placed), positions(notes));
  assert.deepEqual(placed[third], notes[third]);
  await button("Undo").click();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].x === -1300.01, first);
  assert.deepEqual(positions(await saved()), positions(notes));
  assert.deepEqual((await saved())[third], notes[third]);
  await page.reload();
  await card(third).waitFor();
  assert.deepEqual(positions(await saved()), positions(notes));
  await button("Auto place").click();
  await button("Undo").waitFor();
  await card(first).focus();
  await key("p");
  await page.waitForFunction(id => !JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].pinned, first);
  await button("Undo").waitFor({state:"hidden"});
  await key("Meta+z");
  assert.equal((await saved())[first].pinned,false);
  assert.deepEqual(await stored(),files);
});

async function withPins(t, settings = {}) {
  const notes = Object.fromEntries(Object.keys(sample).map((id,i) => [id,{
    id, date:"2026-12-01", pinned:true, x:[-710,810][i], y:[100,50][i],
    captureOrder:i+1, createdAt:1,updatedAt:1,
  }]));
  const layout = JSON.stringify({version:1,nextCaptureOrder:3,notes});
  const app = await open(t,{files:sample,fallback:true,extra:{"lattice-layout:":layout,
    "lattice-physics-settings": JSON.stringify(settings),
  }});
  await app.card(first).waitFor();
  await app.key("Meta+,");
  const slider = app.page.getByRole("slider",{name:"Pinned note distance"});
  await slider.focus();
  return {...app, slider, floating:app.page.getByLabel("Floating note distance")};
}

it("coalesces consecutive pinned-distance changes into a single keyboard Undo", async t => {
  const {page, card, key, button, slider} = await withPins(t);
  for (let i=0; i<2; i++) {
    const before = await page.evaluate(() => localStorage.getItem("lattice-layout:"));
    await key("ArrowRight");
    await page.waitForFunction(previous => localStorage.getItem("lattice-layout:") !== previous, before);
  }
  await key("Escape");
  await button("Undo").waitFor();
  await key("Meta+z");
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].x === -710,first);
  await button("Undo").waitFor({state:"hidden"});
  assert.equal(await page.evaluate(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].x,second),810);
  await key("Meta+,");
  assert.equal(await slider.inputValue(),"1");
  await page.reload();
  await card(first).waitFor();
  await key("Meta+,");
  assert.equal(await slider.inputValue(),"1");
});

it("applies the last slider value even if a previous placement was animating", async t => {
  const {page, key, button, slider, floating} = await withPins(t, {kingDistance:1.3});
  await page.emulateMedia({reducedMotion:"no-preference"});
  await key("ArrowRight");
  await page.locator(".auto-place-button.active").waitFor();
  await key("ArrowRight");
  assert.equal(await slider.inputValue(),"1.4");
  await button("Undo").waitFor({timeout:2500});
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].x !== -710,first,{timeout:2500});
  await floating.press("ArrowRight");
  await slider.press("Meta+z");
  assert.equal(await slider.inputValue(),"1.3");
  assert.equal(await floating.inputValue(),"1.05");
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].x === -710,first);
});

it("undoes a reset together with both distances and keeps later manual changes", async t => {
  const {page, button, slider, floating} = await withPins(t,{nodeDistance:1.4,kingDistance:1.25});
  for (const manual of [false, true]) {
    await button("Reset").click();
    await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].x !== -710,first);
    if (manual) await floating.press("ArrowLeft");
    await button("Undo").click();
    assert.equal(await slider.inputValue(),"1.25");
    assert.equal(await floating.inputValue(),manual ? "0.95" : "1.4");
    await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].x === -710,first);
  }
});

it("cancels pending distance changes without writing transient positions", async t => {
  const {page, slider, floating, key, button} = await withPins(t);
  const snapshot = () => page.evaluate(() => localStorage.getItem("lattice-layout:"));
  const original = await snapshot();
  await page.emulateMedia({reducedMotion:"no-preference"});
  for (const waitForMotion of [false,true]) {
    await slider.press("ArrowRight");
    if (waitForMotion) await page.locator(".auto-place-button.active").waitFor();
    await key("Meta+z");
    assert.equal(await slider.inputValue(),"1");
    await button("Undo").waitFor({state:"hidden"});
    await page.waitForTimeout(650);
    assert.equal(await snapshot(),original);
  }
  await slider.press("End");
  await page.locator(".auto-place-button.active").waitFor();
  await floating.press("ArrowLeft");
  await page.waitForTimeout(650);
  assert.equal(await snapshot(), original);
  assert.equal(await slider.inputValue(),"1");
  assert.equal(await floating.inputValue(),"0.95");
});

it("cancels a round trip on the pin slider without rearranging manual pins", async t => {
  const {page, slider, button} = await withPins(t);
  const snapshot = () => page.evaluate(() => localStorage.getItem("lattice-layout:"));
  const original = await snapshot();
  await page.emulateMedia({reducedMotion:"no-preference"});
  for (const back of ["slider", "reset"]) {
    await slider.press("ArrowRight");
    await page.locator(".auto-place-button.active").waitFor();
    if (back === "reset") await button("Reset").click();
    else await slider.press("ArrowLeft");
    assert.equal(await slider.inputValue(),"1");
    await page.waitForTimeout(800);
    assert.equal(await snapshot(),original);
    assert.equal(await button("Undo").count(),0);
  }
});

it("resets from the last committed spacing even during an interrupted slider move", async t => {
  const {page, slider, floating, button} = await withPins(t,{nodeDistance:1.4,kingDistance:1.25});
  await page.emulateMedia({reducedMotion:"no-preference"});
  await slider.press("End");
  await page.locator(".auto-place-button.active").waitFor();
  await button("Reset").click();
  await page.getByText("Pins rearranged").waitFor();
  await button("Undo").click();
  assert.equal(await slider.inputValue(),"1.25");
  assert.equal(await floating.inputValue(),"1.4");
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].x === -710, first);
});

it("keeps unsaved spacing visible after pins settle until a preference write succeeds", async t => {
  const {page, slider, floating} = await withPins(t);
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (!key.startsWith("lattice-physics-settings")) return write.call(this, key, value);
    };
    window.resumeSettings = () => { Storage.prototype.setItem = write; };
  });
  await slider.press("ArrowRight");
  await page.getByText("Pins rearranged").waitFor();
  const alert = page.getByRole("alert").getByText(/Spacing couldn’t be saved/);
  await alert.waitFor();
  await page.evaluate(() => window.resumeSettings());
  await floating.press("ArrowRight");
  await alert.waitFor({state:"hidden"});
});

// Hold the browser backend's actual per-Space writer lock to simulate slow
// storage, without relying on timers or replacing the persistence functions.
async function holdWriter(page) {
  await page.evaluate(() => new Promise(ready => {
    navigator.locks.request("lattice-space:", () => new Promise(release => {
      window.releaseWriter = release;
      ready();
    }));
  }));
  return () => page.evaluate(() => window.releaseWriter());
}

it("keeps typing during a slow in-place save and recovers later edits on the same document", async t => {
  const {page, field, key, stored, backups} = await open(t, {fallback:true});
  await key("Enter");
  await field.fill("First");
  const release = await holdWriter(page);
  await key("Meta+s");
  await page.getByText("Saving…",{exact:true}).waitFor();
  await page.keyboard.insertText(" + 서울");
  assert.equal(await field.inputValue(),"First + 서울");
  await key("Escape");
  assert.ok(await field.isVisible());
  await release();
  await page.getByText("Unsaved changes",{exact:true}).waitFor();
  assert.deepEqual(Object.values(await stored()),["First"]);
  assert.equal(await backups(),1);
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(),"First + 서울");
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.deepEqual(Object.values(await stored()),["First + 서울"]);
  assert.equal(await backups(),0);
});

it("guards a reverted edit until a successful browser write is acknowledged", async t => {
  const { page, key, field, card, stored, backups } = await open(t, { files: { [first]: "Before" }, fallback: true });
  await card(first).click();
  await key("Meta+e");
  await page.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks);
    navigator.locks.request = async (name, ...args) => {
      const result = await request(name, ...args);
      // localStorage has committed the document. Delay only the reply.
      if (name === "lattice-space:") await new Promise(resolve => { window.acknowledge = resolve; });
      return result;
    };
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (!key.startsWith("lattice-draft:")) write.call(this, key, value);
    };
  });
  await field.fill("After");
  await key("Meta+s");
  await page.waitForFunction(() => !!window.acknowledge);
  await field.fill("Before");
  assert.equal((await stored())[first], "After");
  assert.equal(await backups(), 0);
  assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), false);
  await page.getByText(/Draft recovery is unavailable/).waitFor();
  await page.evaluate(() => window.acknowledge());
  await page.getByText("Unsaved changes", { exact: true }).waitFor();
  assert.equal(await field.inputValue(), "Before");
});

it("honors a second explicit save but leaves later typing unsaved", async t => {
  const files = {[first]:"One"};
  const {page, field, key, stored, card} = await open(t,{files,fallback:true});
  await card(first).click();
  await key("Meta+e");
  await field.fill("Two");
  const release = await holdWriter(page);
  await key("Meta+s");
  await page.keyboard.insertText(" Three");
  await key("Meta+s");
  await page.keyboard.insertText(" Four");
  await release();
  await page.getByText("Unsaved changes",{exact:true}).waitFor();
  assert.equal(await field.inputValue(),"Two Three Four");
  assert.equal((await stored())[first],"Two Three");
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.deepEqual(await stored(),{[first]:"Two Three Four"});
});

it("retains the latest typed snapshot if a concurrent writer wins during a queued save", async t => {
  const {page, field, key, stored, card, backups} = await open(t,{files:{[first]:"One"},fallback:true});
  await card(first).click();
  await key("Meta+e");
  await field.fill("Two");
  const release = await holdWriter(page);
  await key("Meta+s");
  await page.keyboard.insertText(" after");
  await key("Shift+Enter");
  await page.keyboard.insertText(" save");
  await page.evaluate(id => localStorage.setItem("lattice-days",JSON.stringify({[id]:"External"})),first);
  await release();
  await page.locator(".paper-warning").getByText(/Save failed/).waitFor();
  assert.equal(await field.inputValue(),"Two after save");
  assert.equal(await backups(),1);
  assert.deepEqual(await stored(),{[first]:"External"});
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(),"Two after save");
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.deepEqual(Object.values(await stored()).sort(),["External","Two after save"]);
  assert.equal(await backups(),0);
});

it("recovers a new-document draft conflicting with an archived ID as a separate active note", async t => {
  const notes = {[first]:{id:first,date:"2026-12-01",pinned:true,x:55,y:77,
    captureOrder:1,createdAt:1,updatedAt:1,archivedAt:44}};
  const extra = {
    "lattice-layout:":JSON.stringify({version:1,nextCaptureOrder:2,notes}),
    'lattice-draft:v1:"":test':JSON.stringify({id:first,text:"My recovery draft",baseHash:null,updated:5}),
  };
  const {page, stored, field, key, button, backups} = await open(t,{
    files:{[first]:"Archived copy"}, extra, fallback:true,
  });
  await field.waitFor();
  assert.equal(await field.inputValue(),"My recovery draft");
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  const saved = await stored();
  assert.equal(saved[first],"Archived copy");
  assert.equal(Object.keys(saved).length,2);
  assert.deepEqual(Object.values(saved).sort(),["Archived copy","My recovery draft"]);
  assert.equal(await backups(),0);
  await page.reload();
  await page.locator(".glassnote").getByText("My recovery draft").waitFor();
  await button("Workspace options").click();
  await button("Archived notes (1)").click();
  await button("Restore").click();
  await page.locator(".glassnote.pinned").getByText("Archived copy").waitFor();
  assert.deepEqual(await stored(),saved);
});

it("leaves a live draft alone in a second tab and recovers it when its owner reloads", async t => {
  const {page, field, key, backups} = await open(t,{fallback:true});
  await key("Enter");
  await field.fill("Only in the first window");
  const other = await page.context().newPage();
  await other.addInitScript(() => { window.Worker = undefined; });
  await other.goto(origin);
  await other.locator(".capture:enabled").waitFor();
  await other.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await other.locator("textarea").count(),0);
  await other.keyboard.press("Enter");
  await other.locator("textarea").fill("Another draft");
  assert.equal(await backups(),2);
  await other.keyboard.press("Escape");
  await other.getByRole("button",{name:"Discard",exact:true}).click();
  await other.close();
  assert.equal(await backups(),1);
  await page.reload();
  assert.equal(await field.inputValue(),"Only in the first window");
});

it("serializes captures in two tabs even without Web Locks", async t => {
  const init = () => {
    window.Worker = undefined;
    Object.defineProperty(navigator, "locks", {value:undefined});
  };
  const {page, stored, backups} = await open(t, {init});
  const other = await page.context().newPage();
  await other.addInitScript(init);
  await other.goto(origin);
  const pages = [page, other], texts = ["From the first tab", "From the second tab"];
  await Promise.all(pages.map(async (tab, i) => {
    await tab.locator(".capture:enabled").click();
    await tab.locator("textarea").fill(texts[i]);
  }));
  // Queue both real writers behind a third transaction. No timing-dependent
  // race or assumption that the tabs share the same renderer process.
  await page.evaluate(() => new Promise((ready, reject) => {
    const db = indexedDB.open("lattice-writes", 1);
    db.onerror = () => reject(db.error);
    db.onupgradeneeded = () => db.result.createObjectStore("writers");
    db.onsuccess = () => {
      const tx = db.result.transaction("writers", "readwrite");
      const store = tx.objectStore("writers");
      window.releaseWriter = () => { tx.abort(); db.result.close(); };
      const keep = () => {
        store.get(0).onsuccess = () => { ready(); keep(); };
      };
      keep();
    };
  }));
  await Promise.all(pages.map(tab => tab.keyboard.press("Shift+Enter")));
  await Promise.all(pages.map(tab => tab.getByText("Saving…", {exact:true}).waitFor({timeout:2000})));
  assert.deepEqual(await stored(), {});
  await page.evaluate(() => window.releaseWriter());
  await Promise.all(pages.map(tab => tab.locator("textarea").waitFor({state:"hidden"})));
  assert.deepEqual(Object.values(await stored()).sort(), texts);
  assert.equal(await backups(), 0);
});

it("keeps capture open if neither cross-tab storage lock is available", async t => {
  const {page, field, key, stored, backups} = await open(t, {fallback:true, init:() => {
    Object.defineProperty(navigator, "locks", {value:undefined});
    Object.defineProperty(window, "indexedDB", {value:undefined});
  }});
  await key("Enter");
  await field.fill("Keep this draft");
  await key("Shift+Enter");
  await page.locator(".paper-warning").getByText(/lock browser storage/).waitFor();
  assert.equal(await field.inputValue(), "Keep this draft");
  assert.deepEqual(await stored(), {});
  assert.equal(await backups(), 1);
});

it("forks an active draft after another window discards its copy without Web Locks", async t => {
  const noLocks = () => Object.defineProperty(navigator,"locks",{value:undefined});
  const {page, field, key} = await open(t,{fallback:true,init:noLocks});
  await key("Enter");
  await field.fill("A live revision");
  const other = await page.context().newPage();
  await other.addInitScript(noLocks);
  await other.goto(origin);
  const theirs = other.locator("textarea");
  await theirs.waitFor();
  assert.equal(await theirs.inputValue(),"A live revision");
  const before = await page.evaluate(() => Object.keys(localStorage).find(k => k.startsWith("lattice-draft:")));
  await other.keyboard.press("Escape");
  await other.getByRole("button",{name:"Discard",exact:true}).click();
  await page.waitForFunction(old => Object.keys(localStorage).some(k => k !== old && k.startsWith("lattice-draft:")),before);
  await other.close();
  await page.reload();
  assert.equal(await field.inputValue(),"A live revision");
});

it("allows leaving a Space when only automatic capture ordering failed", async t => {
  const extra = {
    "lattice-spaces:":JSON.stringify([["Other","other"]]),
    "lattice-notes:other":JSON.stringify({[second]:"Other Space"}),
  };
  const {page, button, stored, card, key} = await open(t,{files:sample, extra, fallback:true,init:() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k,v) {
      if (k === "lattice-layout:") throw new Error("Read-only folder");
      set.call(this,k,v);
    };
  }});
  await card(first).waitFor();
  await page.getByText(/Read-only folder/).waitFor();
  await card(first).focus();
  await key("p");
  assert.equal(await page.locator(".pinned").count(),0);
  await button("Reload").click();
  await page.getByText(/Read-only folder/).waitFor();
  assert.equal(await page.getByRole("dialog").count(),0);
  await page.locator(".space-picker").click();
  await page.locator(".space-result").filter({hasText:"Other"}).click();
  await card(second).getByText("Other Space").waitFor();
  assert.deepEqual(await stored(),sample);
  assert.equal(await page.evaluate(()=>localStorage.getItem("lattice-layout:")),null);
});

it("bounds blocked derived transactions while switching Spaces and retains the saved pin", async t => {
  const {page, card, key} = await open(t,{files:sample,fallback:true,extra:{
    "lattice-spaces:":JSON.stringify([["Other","other"]]),
    "lattice-notes:other":JSON.stringify({[second]:"Other Space"}),
  }});
  await card(first).waitFor();
  await page.evaluate(() => new Promise((ready,reject) => {
    const db = indexedDB.open("lattice-cache",1);
    db.onerror = () => reject(db.error);
    db.onsuccess = () => {
      const tx = db.result.transaction("semantic-cache","readwrite");
      const store = tx.objectStore("semantic-cache");
      window.releaseCache = () => { tx.abort(); db.result.close(); };
      const keep = () => {
        store.get("hold").onsuccess = () => { ready(); keep(); };
      };
      keep();
    };
  }));
  await card(first).focus();
  await key("p");
  await page.locator(".glassnote.pinned").waitFor();
  await page.locator(".space-picker").click();
  await page.locator(".space-result").filter({hasText:"Other"}).click();
  // Exercise a read blocked by the same live writer, still without releasing it.
  await card(second).getByText("Other Space").waitFor();
  assert.equal(await page.evaluate(id=>JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].pinned,first),true);
  await page.evaluate(()=>window.releaseCache());
  await page.locator(".space-picker").click();
  await page.locator(".space-result").first().click();
  await card(first).and(page.locator(".pinned")).waitFor();
});

it("shows the displaced daily line and the separate revision without rewriting either", async t => {
  const date = first.split("@")[0];
  const {page, stored, field, card, button, key} = await open(t,{files:{[date]:"- Orchard\n- Stream"},fallback:true});
  await card(first).click();
  await button("Edit Markdown").click();
  await field.fill("Waterfall");
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  await page.waitForFunction(id=>!!JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].legacyLineHash,first);
  const before = await page.evaluate(() => localStorage.getItem("lattice-layout:"));
  const replaced = {[date]:"- Meadow\n- Orchard\n- Stream",[first]:"Waterfall"};
  await page.evaluate(data=>localStorage.setItem("lattice-days",JSON.stringify(data)), replaced);
  await page.reload();
  await card(first).getByText("Waterfall").waitFor();
  const notice = page.locator(".workspace-notice");
  await notice.getByText(/Review affected/).click();
  assert.match(await notice.innerText(),/line 2/);
  assert.match(await notice.innerText(),/- Orchard/);
  assert.deepEqual(await stored(),replaced);
  assert.equal(await page.evaluate(()=>localStorage.getItem("lattice-layout:")),before);
  await card(first).focus();
  await key("p");
  assert.equal(await page.locator(".pinned").count(),0);
});

it("keeps a scratchpad edit for Save as copy when its layout disappears during a save", async t => {
  const date = first.slice(0, 10);
  const files = { [date]: "- First\n- Original" };
  const { page, card, field, key, stored, button, backups } = await open(t, { files, fallback: true });
  await card(first).click();
  await button("Edit Markdown").click();
  await field.fill("My edit");
  const release = await holdWriter(page);
  await key("Shift+Enter");
  await page.getByText("Saving…", { exact: true }).waitFor();
  await page.evaluate(() => localStorage.removeItem("lattice-layout:"));
  await release();
  await page.locator(".paper-warning").getByText(/scratchpad line/).waitFor();
  assert.equal(await field.inputValue(), "My edit");
  assert.equal(await backups(), 1);
  assert.deepEqual(await stored(), files);
  await button("Save as copy").click();
  await field.waitFor({ state: "hidden" });
  const saved = await stored();
  assert.equal(saved[first], undefined);
  assert.deepEqual(Object.values(saved).sort(), [files[date], "My edit"].sort());
  assert.equal(await backups(), 0);
  saved[date] = "- First\n- Inserted\n- Original";
  await page.evaluate(data => localStorage.setItem("lattice-days", JSON.stringify(data)), saved);
  await page.reload();
  await card(first).getByText("Inserted").waitFor();
  await page.locator(".glassnote").getByText("My edit").waitFor();
});

it("guards browser reload only while manual pins are uncommitted", async t => {
  const {page, key, card} = await open(t,{files:sample,fallback:true});
  await card(first).waitFor();
  const blocks = () => page.evaluate(()=>!window.dispatchEvent(new Event("beforeunload",{cancelable:true})));
  assert.equal(await blocks(),false);
  const release = await holdWriter(page);
  await card(first).focus();
  await key("p");
  await page.locator(".glassnote.pinned").waitFor();
  assert.equal(await blocks(),true);
  await release();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].pinned,first);
  assert.equal(await blocks(),false);
});

it("guards an unfinished restore even when a new capture already has a recovery draft", async t => {
  const { page, key, card, button, field, stored, backups } = await open(t, { files: sample, fallback: true });
  const canUnload = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  const archived = () => page.evaluate(id => !!JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].archivedAt, first);
  await card(first).click();
  await button("Archive note").click();
  await page.locator(".savefeedback").filter({ hasText: "Note archived" }).waitFor();
  const release = await holdWriter(page);
  await button("Workspace options").click();
  await button("Archived notes (1)").click();
  await button("Restore").click();
  await card(first).waitFor();
  await key("Meta+n");
  await field.fill("Unfinished ☕ 서울");
  assert.equal(await backups(), 1);
  assert.equal(await archived(), true);
  assert.equal(await canUnload(), false);
  await release();
  await page.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  assert.equal(await archived(), false);
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(), "Unfinished ☕ 서울");
  await key("Shift+Enter");
  await field.waitFor({ state: "hidden" });
  await card(first).waitFor();
  assert.deepEqual(Object.values(await stored()).sort(), [...Object.values(sample), "Unfinished ☕ 서울"].sort());
});

it("restores keyboard focus and the prior view after cancelling a search from a card", async t => {
  const notes = Object.fromEntries(Object.keys(sample).map((id,i)=>[id,{
    id, date:"2026-12-01", captureOrder:i+1, updatedAt:1,createdAt:1,
    pinned:true,x:i === 0 ? -1300:1300,y:0,
  }]));
  const layout = JSON.stringify({version:1,notes,nextCaptureOrder:3});
  const {page, key, card} = await open(t,{files:sample,fallback:true,extra:{"lattice-layout:":layout}});
  await card(first).focus();
  await key("ArrowRight");
  const transform = () => page.locator(".space-content").evaluate(el=>el.style.transform);
  const initial = await transform();
  await key("Meta+f");
  await page.getByRole("combobox").fill('"Research notes"');
  await card(first).and(page.locator(".search-focus")).waitFor();
  assert.notEqual(await transform(),initial);
  await key("Escape");
  await page.getByRole("combobox").waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.noteId),second);
  assert.equal(await transform(),initial);
  await key("ArrowLeft");
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.noteId),first);
});

it("allows Escape to cancel composition in archive search before dismissing the dialog",async t => {
  const entries = Array.from({length:7},(_,i)=>["2026-12-01@"+i,"Archived "+i]);
  const files = Object.fromEntries(entries);
  const notes = Object.fromEntries(entries.map(([id],i)=>[id,{
    id,date:"2026-12-01",pinned:false,captureOrder:i+1,createdAt:1,updatedAt:1,archivedAt:3,
  }]));
  const layout = JSON.stringify({version:1,notes,nextCaptureOrder:8});
  const {page,key,button} = await open(t,{files,fallback:true,extra:{"lattice-layout:":layout}});
  await button("View archived notes (7)").click();
  const input = page.getByRole("textbox",{name:"Find an archived note"});
  await input.dispatchEvent("compositionstart",{data:"尋"});
  await key("Escape");
  assert.ok(await input.isVisible());
  await input.dispatchEvent("compositionend",{data:"尋"});
  await key("Escape");
  await input.waitFor({state:"hidden"});
});

it("pauses decorative paints behind the reader, on blur and during Reduce Motion", async t => {
  const {page, key, card} = await open(t, {files:sample, fallback:true, init:() => {
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    window.paints = 0;
    CanvasRenderingContext2D.prototype.clearRect = function(...args) {
      if (this.canvas.closest(".space-map")) window.paints++;
      return clear.apply(this,args);
    };
  }});
  const moving = async () => {
    const start = await page.evaluate(()=>window.paints);
    await page.waitForFunction(start=>window.paints >= start + 3, start);
  };
  const paused = async () => {
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const start = await page.evaluate(()=>window.paints);
    await page.waitForTimeout(160);
    assert.equal(await page.evaluate(()=>window.paints),start);
  };
  await card(first).waitFor();
  await page.emulateMedia({reducedMotion:"no-preference"});
  await moving();
  await card(first).click();
  await page.getByRole("article").waitFor();
  await paused();
  await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
  await key("Escape");
  await page.getByRole("article").waitFor({state:"hidden"});
  await paused();
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await moving();
  await page.emulateMedia({reducedMotion:"reduce"});
  await paused();
});

it("lets Enter edit the document after leaving a link query with a changed selection", async t => {
  const {page, key, field} = await open(t,{files:sample, fallback:true});
  await key("Meta+n");
  await field.fill("Idea [[Ma");
  const picker = page.getByRole("listbox", {name:"Link to a note"});
  await picker.waitFor();
  await field.evaluate(el => el.setSelectionRange(4,4));
  await key("Enter");
  await picker.waitFor({state:"hidden"});
  assert.equal(await field.inputValue(), "Idea\n [[Ma");
});

it("keeps a stale edit available as a separate copy when a second window archives the document", async t => {
  const { page, key, field, button, card, stored, backups } = await open(t, {
    files: { [first]: "Archived original" }, fallback: true,
  });
  await card(first).click();
  await key("Meta+e");
  await field.fill("Independent edit");
  const other = await page.context().newPage();
  await other.addInitScript(() => { window.Worker = undefined; });
  await other.goto(origin);
  await other.locator(".glassnote").click();
  await other.getByRole("button", { name: "Archive note" }).click();
  await other.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].archivedAt, first);
  await page.bringToFront();
  await key("Shift+Enter");
  await page.getByText(/was archived in another window/).waitFor();
  assert.equal(await field.inputValue(), "Independent edit");
  assert.equal(await backups(), 1);
  assert.equal((await stored())[first], "Archived original");
  await button("Save as copy").click();
  await field.waitFor({ state: "hidden" });
  assert.equal(await backups(), 0);
  await page.reload();
  await page.locator(".glassnote").getByText("Independent edit").waitFor();
  assert.equal(await card(first).count(), 0);
  await button("Workspace options").click();
  await button("Archived notes (1)").click();
  assert.equal(await page.locator(".archive summary").innerText(), "Archived original");
});

it("keeps the archive readable and explains why restore is disabled during a legacy conflict", async t => {
  const date = first.slice(0, 10);
  const { page, button, card } = await open(t, { files: {
    [date]: "Original line", [first]: "Archived article",
  }, fallback: true });
  await card(first).click();
  await button("Archive note").click();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].archivedAt, first);
  await page.evaluate(date => {
    const files = JSON.parse(localStorage.getItem("lattice-days"));
    localStorage.setItem("lattice-days", JSON.stringify({ ...files, [date]: "Original line\nNew thought" }));
  }, date);
  await page.reload();
  await page.getByText(/Pinning and archiving unavailable/).waitFor();
  await button("Workspace options").click();
  await button("Archived notes (1)").click();
  await page.getByText(/Resolve the layout warning/).waitFor();
  assert.equal(await button("Restore").isDisabled(), true);
  await page.locator(".archive summary").click();
  assert.equal(await page.locator(".archive pre").innerText(), "Archived article");
});

it("does not display a live draft if ownership changes after another tab takes its lock snapshot", async t => {
  const { page, key, field, backups } = await open(t, { fallback: true });
  await key("Meta+n");
  await field.fill("One live draft");
  await page.waitForFunction(async () => (await navigator.locks.query()).held.some(l => l.name.startsWith("lattice-draft:")));
  const late = await page.context().newPage();
  await late.addInitScript(() => {
    window.Worker = undefined;
    // Equivalent to a snapshot taken before the writer acquired the lock.
    navigator.locks.query = async () => ({ held: [], pending: [] });
  });
  await late.goto(origin);
  await late.locator(".capture:enabled").waitFor();
  await late.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await late.locator("textarea").count(), 0);
  assert.equal(await backups(), 1);
  assert.equal(await field.inputValue(), "One live draft");
  await late.close();
});

it("recovers a single stored draft into only one of two simultaneously opening windows", async t => {
  const { page } = await open(t, { fallback: true });
  await page.evaluate(() => localStorage.setItem('lattice-draft:v1:"":shared', JSON.stringify({
    id: "2026-12-01@a12", text: "One recovery", updated: 1, baseHash: null,
  })));
  const pair = await Promise.all([page.context().newPage(), page.context().newPage()]);
  await Promise.all(pair.map(async p => {
    await p.addInitScript(() => {
      window.Worker = undefined;
      navigator.locks.query = async () => ({ held: [], pending: [] });
    });
    await p.goto(origin);
  }));
  await Promise.all(pair.map(p => p.locator(".capture:enabled").waitFor()));
  const editors = await Promise.all(pair.map(p => p.locator("textarea").count()));
  assert.deepEqual([...editors].sort(), [0, 1]);
  const owner = pair[editors.indexOf(1)];
  assert.equal(await owner.locator("textarea").inputValue(), "One recovery");
  await Promise.all(pair.map(p => p.close()));
  await page.reload();
  assert.equal(await page.locator("textarea").inputValue(), "One recovery");
});

it("keeps unrelated categories hidden when undoing archive and restoring from the list", async t => {
  const { page, button, key, card } = await open(t, { fallback: true, files: {
    [first]: "- [ ] Pack bag", [second]: "Travel notes", "2026-12-01@3": "- [x] Buy lunch",
  } });
  await card(first).waitFor();
  await button("Workspace options").click();
  const notes = page.getByLabel("Notes", { exact: true });
  const completed = page.getByLabel("Completed tasks", { exact: true });
  await notes.uncheck();
  await completed.uncheck();
  await key("Escape");
  for (const shortcut of [true, false]) {
    await card(first).click();
    await button("Archive note").click();
    await button("Undo").waitFor();
    if (shortcut) await key("Meta+z");
    else {
      await button("Workspace options").click();
      await button("Archived notes (1)").click();
      await button("Restore").click();
    }
    await card(first).waitFor();
    assert.equal(await page.locator(".glassnote").count(), 1);
    await button("Workspace options").click();
    assert.ok(!(await notes.isChecked()) && !(await completed.isChecked()));
    await key("Escape");
  }
});

it("enters the map with arrows from Fit and capture, with a reliable shortcut for writing", async t => {
  const { page, key, field, card, button } = await open(t, { files: { [first]: "Dinner" }, fallback: true });
  await card(first).waitFor();
  assert.equal(await button("Write a note").locator("kbd").textContent(), "⌘ N");
  for (const action of ["Fit all notes", "Write a note"]) {
    await button(action).focus();
    await key("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.noteId), first);
    await key("Enter");
    await page.locator(".paper-text").waitFor();
    await key("Escape");
    await key("Meta+n");
    await field.waitFor();
    assert.equal(await field.inputValue(), "");
    await key("Escape");
  }
});

it("isolates both spacing controls and settled positions, keeping the previous global preference as a default", async t => {
  const other = "2026-12-01@e";
  const shared = JSON.stringify({nodeDistance:0.75,kingDistance:1.15});
  const files = { ...sample, "2026-12-01@3":"[[Research notes]]", "2026-12-01@4":"[[Markov chains]]" };
  const { page, card, key, button } = await open(t, { files, fallback:true, extra:{
    "lattice-spaces:": JSON.stringify([["Other", "other"]]),
    "lattice-notes:other": JSON.stringify({[other]:"Another notebook"}),
    "lattice-physics-settings": shared,
  }});
  const coordinates = () => page.locator(".glassnote").evaluateAll(nodes => nodes.map(el => el.style.transform));
  const floating = page.getByLabel("Floating note distance");
  const pinned = page.getByLabel("Pinned note distance");
  async function visit(name, id) {
    await page.locator(".space-picker").click();
    await page.locator(".space-result").getByText(name, {exact:true}).click();
    await card(id).waitFor();
    await page.locator('.space-map[aria-busy="false"]').waitFor();
  }
  async function read(a,b) {
    await button("Settings").click();
    assert.equal(await floating.inputValue(), a);
    assert.equal(await pinned.inputValue(), b);
    await key("Escape");
  }
  await card(first).waitFor();
  await page.locator('.space-map[aria-busy="false"]').waitFor();
  await read("0.75","1.15");
  const start = await coordinates();
  await visit("Other", other);
  await read("0.75","1.15");
  await key("Meta+,");
  await floating.press("End");
  await pinned.press("Home");
  await key("Escape");
  await read("2.5","0.5");
  await visit("Space",first);
  assert.deepEqual(await coordinates(), start);
  await read("0.75","1.15");
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-physics-settings")), shared);
  await visit("Other",other);
  await page.reload();
  await card(other).waitFor();
  await read("2.5","0.5");
  await button("Settings").click();
  await button("Reset").click();
  await key("Escape");
  await read("1","1");
  await visit("Space",first);
  await read("0.75","1.15");
});

it("leaves the editor and local backup intact if browser storage silently ignores a note save", async t => {
  const {page, field, key, button, stored, backups} = await open(t, {fallback:true, init: () => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "lattice-days" && !window.retry) return;
      return set.call(this, key, value);
    };
  }});
  await key("Meta+n");
  await field.fill("Saved only after retry");
  await key("Shift+Enter");
  await button("Retry save").waitFor({timeout:1500});
  assert.deepEqual(await stored(), {});
  assert.equal(await field.inputValue(), "Saved only after retry");
  assert.equal(await backups(), 1);
  await page.evaluate(() => { window.retry = true; });
  await button("Retry save").click();
  await field.waitFor({state:"hidden"});
  assert.deepEqual(Object.values(await stored()), ["Saved only after retry"]);
  assert.equal(await backups(), 0);
});

it("reveals covered journal text and recovers a separate draft before the first keystroke", async t => {
  const date = "2026-12-01";
  const line = "  - [ ] Café 서울 and 台北 🌱  ";
  const files = { [date]: "- Journal start\r\n" + line + "\r\n\r\n", [first]: "Revised travel notes" };
  const {page,key,button,card,field,stored,backups} = await open(t,{files, fallback:true});
  await card(first).click();
  await button("Archive note").click();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].archivedAt,first);
  const archived = () => page.evaluate(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id],first);
  const record = await archived();
  await page.reload();
  await button("Workspace options").click();
  await button("Original scratchpad lines (1)").click();
  const review = page.getByRole("dialog",{name:"Original scratchpad lines"});
  await review.locator("summary").click();
  assert.equal(await review.locator("pre").textContent(),line);
  assert.match(await review.locator("small").innerText(),/2026-12-01.md · Line 2/);
  assert.match(await review.locator("small").innerText(),/2026-12-01@1.md/);
  await key("Meta+n");
  assert.equal(await field.count(),0);
  await button("New draft").click();
  assert.equal(await field.inputValue(),line);
  assert.equal(await backups(),1);
  assert.deepEqual(await stored(),files);
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(),line);
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.equal(await backups(),0);
  const result = await stored();
  const copies = Object.keys(result).filter(id => !Object.hasOwn(files,id));
  assert.equal(copies.length,1);
  assert.deepEqual(result,{...files,[copies[0]]:line});
  assert.deepEqual(await archived(),record);
  await button("Settings").click();
  await page.locator(".erase-trigger").click();
  assert.match(await page.locator("#erase-message").innerText(),/original scratchpad lines/);
  await button("Cancel").click();
  assert.deepEqual(await stored(),result);
});

it("lists newly superseded lines, honors composition and discards a copy without changing the journal", async t => {
  const date = "2026-12-01";
  const files = { [date]: Array.from({length:8},(_,i) => "- Entry " + i).join("\n") };
  for (let i=2;i<8;i++) files[date+"@"+i] = "Document " + i;
  const {page,key,button,card,field,stored,backups} = await open(t,{files,fallback:true});
  await card(first).click();
  await key("Meta+e");
  await field.fill("Updated first line");
  await key("Shift+Enter");
  await button("Workspace options").click();
  await button("Original scratchpad lines (7)").click();
  const input = page.getByLabel("Find an original line");
  await input.fill("entry 1");
  await input.dispatchEvent("compositionstart",{data:"選"});
  await key("Escape");
  assert.ok(await input.isVisible());
  await input.dispatchEvent("compositionend",{data:"選"});
  await button("New draft").click();
  assert.equal(await field.inputValue(),"- Entry 1");
  await key("Escape");
  await button("Discard").click();
  await field.waitFor({state:"hidden"});
  assert.equal(await backups(),0);
  assert.deepEqual(await stored(),{...files,[first]:"Updated first line"});
});

it("keeps mixed line endings on a recovered copy after an external edit", async t => {
  const original = "alpha\r\nbeta\rgamma\ndelta\r\n";
  const id = "2026-12-01@abc";
  const {page, field, key, card, button, stored} = await open(t,{files:{[id]:original}, fallback:true});
  const draft = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith("lattice-draft:"));
    return JSON.parse(localStorage.getItem(key)).text;
  });
  const prefix = async text => {
    await field.evaluate(e => e.setSelectionRange(0,0));
    await page.keyboard.insertText(text);
  };
  await card(id).click();
  await button("Edit Markdown").click();
  await prefix("X");
  assert.equal(await draft(),"X" + original);
  await page.evaluate(id => localStorage.setItem("lattice-days", JSON.stringify({[id]:"external revision"})),id);
  await page.reload();
  await page.getByText(/The original changed/).waitFor();
  await prefix("Y");
  assert.equal(await draft(),"YX" + original);
  await key("Meta+s");
  await page.getByText("Saved locally").waitFor();
  await prefix("Z");
  await key("Shift+Enter");
  await field.waitFor({state:"detached"});
  const data = await stored();
  assert.equal(data[id],"external revision");
  assert.deepEqual(Object.values(data).sort(), ["ZYX" + original,"external revision"]);
});

it("keeps a CRLF journal delimiter out of the first edit and its numbered file", async t => {
  const date = "2026-12-01", original = "- alpha\r\n- [x] beta\r\n";
  const {page, field, key, card, button, stored} = await open(t,{files:{[date]:original},fallback:true});
  for (const [i, text] of ["alpha","- [x] beta"].entries()) {
    const id = date + "@" + i;
    await card(id).click();
    await button("Edit Markdown").click();
    assert.equal(await field.inputValue(),text);
    await field.evaluate(e => e.setSelectionRange(0,0));
    await page.keyboard.insertText("Added\n");
    await key("Shift+Enter");
    await field.waitFor({state:"detached"});
    const data = await stored();
    assert.equal(data[date],original);
    assert.equal(data[id],"Added\n" + text);
  }
});

it("can recover the only scratchpad line while its numbered revision is missing", async t => {
  const date = "2026-12-01", id = date+"@0", line = "- East gate  ", revision = "Later version";
  const {page, key, button, card, field, stored} = await open(t,{files:{[date]:line,[id]:revision}, fallback:true});
  await card(id).waitFor();
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:"))?.notes[id]?.legacyOverride,id);
  await page.evaluate(({date,line}) => localStorage.setItem("lattice-days",JSON.stringify({[date]:line})),{date,line});
  await page.reload();
  await page.getByRole("alert").getByText(/numbered note/).waitFor();
  assert.equal(await card(id).count(),0);
  await button("Review originals").click();
  const review = page.getByRole("dialog",{name:"Original scratchpad lines"});
  await review.locator("summary").click();
  assert.match(await review.innerText(),/Unavailable.*2026-12-01@0.md/);
  await button("New draft").click();
  assert.equal(await field.inputValue(),line);
  await key("Shift+Enter");
  await field.waitFor({state:"detached"});
  const files = await stored();
  assert.equal(files[date],line);
  assert.equal(files[id],undefined);
  assert.equal(Object.values(files).length,2);
  assert.equal(await card(id).count(),0);
  await page.evaluate(({id,revision}) => {
    const files = JSON.parse(localStorage.getItem("lattice-days"));
    localStorage.setItem("lattice-days",JSON.stringify({...files,[id]:revision}));
  },{id,revision});
  await button("Reload").click();
  await card(id).waitFor();
  assert.equal(await card(id).innerText(),revision);
  assert.equal(await page.getByRole("alert").count(),0);
});

it("refreshes Spaces on open without switching to the last Space used in another tab", async t => {
  const {page, button, card} = await open(t, {files:sample, fallback:true});
  const other = await page.context().newPage();
  await other.addInitScript(() => { window.Worker = undefined; });
  await other.goto(origin);
  await other.locator(".capture:enabled").waitFor();
  await other.locator(".space-picker").click();
  await other.getByLabel("New Space name").fill("Seminar");
  await other.getByRole("button", {name:"Create", exact:true}).click();
  await other.locator(".space-picker").filter({hasText:"Seminar"}).waitFor();
  await other.close();
  await page.locator(".space-picker").click();
  await page.locator(".space-result").filter({hasText:"Seminar"}).waitFor();
  assert.equal(await page.locator('.space-result[aria-current="true"]').textContent(), "Space");
  await button("Close").click();
  await card(first).waitFor();
  await page.locator(".space-picker").click();
  await page.locator(".space-result").filter({hasText:"Seminar"}).click();
  await page.locator(".space-picker").filter({hasText:"Seminar"}).waitFor();
  assert.equal(await card(first).count(), 0);
});

it("keeps derived vectors out of the draft quota when IndexedDB is missing", async t => {
  const files = Object.fromEntries(Array.from({length:34}, (_,i) =>
    ["2026-12-12@a" + i, "Book appointment for research study " + i]));
  const cacheKey = "lattice-semantic-cache:";
  const {page, key, field, stored, backups} = await open(t, {files, fallback:true,
    extra:{[cacheKey]:"invalid legacy cache"}, init:() => {
      Object.defineProperty(window,"indexedDB",{value:undefined});
    }});
  await page.waitForFunction(key => !localStorage.getItem(key),cacheKey);
  // Leave room for one note, its recovery data and the updated layout.
  // A localStorage fallback for all 34 embeddings would exceed that.
  await page.evaluate(() => {
    const used = Object.keys(localStorage).reduce((n,k) => n + k.length + localStorage.getItem(k).length,0);
    localStorage.setItem("filler", "x".repeat(5 * 1024 * 1024 - used - 64 * 1024));
  });
  await key("Meta+n");
  const body = "x".repeat(8000);
  await field.fill(body);
  assert.equal(await backups(),1);
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.ok(Object.values(await stored()).includes(body));
  assert.equal(await backups(),0);
  await page.reload();
  await page.locator(".glassnote").first().waitFor();
  assert.equal(await page.evaluate(k => localStorage.getItem(k),cacheKey), null);
});

it("keeps a selected link after saving a draft with the very same title", async t => {
  const {page, field, key, button, stored} = await open(t,{files:{[first]:"# Weekly notes\n\nOriginal session"},fallback:true});
  await key("Meta+n");
  await field.fill("# Weekly notes\n\nSee [[Week");
  await key("Tab");
  assert.equal(await field.inputValue(),"# Weekly notes\n\nSee [[" + first + "|Weekly notes]]");
  await key("Meta+e");
  const link = button("Weekly notes");
  await link.waitFor();
  await key("Meta+s");
  await page.getByText("Saved locally",{exact:true}).waitFor();
  assert.equal(Object.keys(await stored()).length,2);
  await link.click();
  await page.getByText("Original session",{exact:true}).waitFor();
  await page.getByLabel("Backlinks").getByRole("button",{name:"Weekly notes"}).waitFor();
});

it("completes an existing first table header without a leading pipe", async t => {
  const { page, key, field } = await open(t, { files: sample, fallback: true });
  await key("Meta+n");
  await field.fill(" | Owner\n--- | ---\nSession | Anna");
  await field.evaluate(el => el.setSelectionRange(0, 0));
  await page.keyboard.type("[[Mar");
  await key("Tab");
  assert.equal(await field.inputValue(), "[[" + second + "\\|Markov chains]] | Owner\n--- | ---\nSession | Anna");
  await key("Meta+e");
  assert.deepEqual(await page.getByRole("columnheader").allTextContents(), ["Markov chains", "Owner"]);
  assert.deepEqual(await page.getByRole("cell").allTextContents(), ["Session", "Anna"]);
  await page.locator("th .paper-link").waitFor();
});

it("keeps a generated alias and its neighbor in separate GFM cells through edit, save and reload", async t => {
  const destination = "2026-12-12@11111111-0000-4000-aaaa-111122223333";
  const files = {[destination]:"# Use ~~strikethrough~~\n\nRead the original."};
  const {page, field, key, button, stored,card} = await open(t,{files,fallback:true});
  const prefix = "| Document | Owner |\n|---|---|\n| ";
  await key("Meta+n");
  await field.fill(prefix+"[[Use");
  await key("Tab");
  const link = "[["+destination+"\\|Use strikethrough]]";
  assert.equal(await field.inputValue(),prefix+link);
  await page.keyboard.insertText(" | Anna |");
  await key("Meta+e");
  const verify = async () => {
    assert.deepEqual(await page.getByRole("cell").allTextContents(),["Use strikethrough","Anna"]);
    await button("Use strikethrough").waitFor();
  };
  await verify();
  await key("Shift+Enter");
  await field.waitFor({state:"detached"});
  const all = await stored(), saved = Object.keys(all).find(k=>k!==destination);
  assert.equal(all[saved],prefix+link+" | Anna |");
  await page.reload();
  await card(saved).click();
  await verify();
  await button("Use strikethrough").click();
  await page.getByText("Read the original.",{exact:true}).waitFor();
  assert.deepEqual(await stored(),all);
});

it("keeps Undo available after opening the full options menu in a small window", async t => {
  const {page, card, button, key} = await open(t,{files:sample, fallback:true});
  await card(second).click();
  await button("Archive note").click();
  await button("Undo").waitFor();
  await button("Workspace options").click();
  await button("Archived notes (1)").waitFor();
  assert.equal(await button("Undo").count(),0);
  await page.getByLabel("Grid").check();
  await key("Escape");
  await button("Undo").click();
  await card(second).waitFor();
});

it("keeps a journal link inactive after insertion and restores it with the original line", async t => {
  const date = "2026-12-01", journal = "- Budget\r\n- Dinner";
  const {page,field,key,card,stored} = await open(t, {files:{[date]:journal},fallback:true});
  await key("Meta+n");
  await field.fill("# Meeting notes\n\nSee [[Bud");
  await page.getByRole("listbox", {name:"Link to a note"}).waitFor();
  await key("Tab");
  assert.match(await field.inputValue(), /\[\[2026-12-01@0#[a-f0-9]{16}\|Budget\]\]/);
  await key("Shift+Enter");
  await field.waitFor({state:"hidden"});
  const saved = await stored();
  const id = Object.keys(saved).find(key => key !== date);
  assert.ok(id);
  const change = async text => {
    await page.evaluate(data => localStorage.setItem("lattice-days", JSON.stringify(data)), {...saved,[date]:text});
    await page.reload();
    await card(id).click();
    await page.getByRole("heading", {name:"Meeting notes"}).waitFor();
  };
  await change("- Rental contract\r\n" + journal);
  await page.getByTitle("The original scratchpad line changed or is unavailable").waitFor();
  assert.equal(await page.locator(".paper-link").count(),0);
  await key("Escape");
  await change(journal.replace("\r",""));
  await page.locator(".paper-link").filter({hasText:"Budget"}).click();
  await page.getByLabel("Backlinks").getByRole("button",{name:"Meeting notes"}).waitFor();
  assert.equal((await stored())[id],saved[id]);
});

it("rejects a capture if its browser Space disappears while waiting for the lock", async t => {
  const list = JSON.stringify([["Field", "field"]]);
  const {page,field,key,button} = await open(t, {extra: {
    "lattice-spaces:":list, "lattice-current-space:":"field",
  },fallback:true});
  await page.locator(".space-picker").filter({hasText:"Field"}).waitFor();
  await key("Meta+n");
  await field.fill("Keep this thought");
  await page.evaluate(() => new Promise(started => {
    navigator.locks.request("lattice-space:field", () =>
      new Promise(done => { window.releaseWriter = done; started(); }));
  }));
  await key("Shift+Enter");
  await page.waitForFunction(async () => (await navigator.locks.query()).pending.some(l => l.name === "lattice-space:field"));
  await page.evaluate(() => {
    localStorage.removeItem("lattice-spaces:");
    window.releaseWriter();
  });
  await page.getByText(/no longer listed/).waitFor({timeout:2500});
  assert.equal(await field.inputValue(), "Keep this thought");
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-notes:field")), null);
  await page.evaluate(entries => localStorage.setItem("lattice-spaces:",entries),list);
  await button("Retry save").click();
  await field.waitFor({state:"hidden"});
  assert.deepEqual(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("lattice-notes:field")))),["Keep this thought"]);
});

it("recovers a scratchpad draft in place only while its original raw row matches", async t => {
  const date = "2026-12-01", id = date + "@1";
  const source = "- Morning market\n  - Buy apples\n- School event\n  * Buy apples";
  const moved = "- School event\n  * Buy apples";
  const revision = "Buy apples for market, 25 lb";
  const {page, field, card, key, button, stored} = await open(t, {files: {[date]: source}, fallback: true});
  await card(id).click();
  await button("Edit Markdown").click();
  await field.fill(revision);
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(), revision);
  assert.equal(await page.getByText(/The original changed/).count(), 0);
  await page.evaluate(files => localStorage.setItem("lattice-days", JSON.stringify(files)), {[date]: moved});
  await page.reload();
  await page.getByText(/The original changed/).waitFor();
  assert.equal(await field.inputValue(), revision);
  await key("Shift+Enter");
  await field.waitFor({state:"detached"});
  const saved = await stored();
  assert.equal(saved[date], moved);
  assert.equal(saved[id], undefined);
  assert.deepEqual(Object.values(saved).sort(), [moved, revision]);
  await page.reload();
  await card(id).getByText("Buy apples").waitFor();
});

for (const retry of [false, true]) {
  it("preserves the original through a temporary layout outage and " + (retry ? "Retry save" : "Save as copy"), async t => {
    const date = first.slice(0,10);
    const files = {[date]: "- First\n- Original"};
    const {page,card,button,field,key,stored,backups} = await open(t,{files,fallback:true});
    await card(first).click();
    await button("Edit Markdown").click();
    await field.fill("My edit");
    await page.evaluate(denyRead => {
      const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
      if (denyRead) Storage.prototype.getItem = function(k) {
        if (k === "lattice-layout:") throw new Error("Folder unavailable");
        return get.call(this,k);
      };
      Storage.prototype.setItem = function(k,v) {
        if (k === "lattice-layout:") throw new Error("Layout unavailable");
        return set.call(this,k,v);
      };
      window.allowLayout = () => { Storage.prototype.getItem = get; Storage.prototype.setItem = set; };
    }, !retry);
    await key("Shift+Enter");
    await page.locator(".paper-warning").getByText(/unavailable/).waitFor();
    assert.equal(await field.inputValue(), "My edit");
    assert.deepEqual(await stored(), files);
    assert.equal(await backups(), 1);
    await page.evaluate(() => window.allowLayout());
    await button(retry ? "Retry save" : "Save as copy").click();
    await field.waitFor({state:"hidden"});
    assert.equal(await backups(), 0);
    const saved = await stored();
    assert.equal(saved[date],files[date]);
    assert.equal(saved[first],retry ? "My edit" : undefined);
    assert.deepEqual(Object.values(saved).sort(),[files[date],"My edit"].sort());
    await page.reload();
    await card(first).getByText(retry ? "My edit" : "Original").waitFor();
    await page.locator(".glassnote").getByText("My edit").waitFor();
  });
}

it("confirms and opens the latest saved capture while a populated Space waits for the model", async t => {
  const {page, key, field, stored, button, card} = await open(t, {files:sample, init: () => {
    window.Worker = class {
      constructor() { window.releaseModel = () => this.onmessage({data:{type:"unavailable"}}); }
      postMessage() {}
      terminate() {}
    };
  }});
  const openSaved = button("Open saved note");
  await button("Browse recent notes").waitFor();
  assert.equal(await openSaved.count(),0);
  const ids = [];
  for (const title of ["Pending idea one", "Pending idea two"]) {
    await key("Meta+n");
    await field.fill("# " + title);
    await key("Shift+Enter");
    await field.waitFor({state:"hidden"});
    const id = Object.entries(await stored()).find(([,body]) => body === "# " + title)?.[0];
    assert.ok(id);
    ids.push(id);
    await page.locator(".empty-location").getByText(/Saved locally/).waitFor({timeout:1500});
    await button("Browse recent notes").waitFor();
    await openSaved.click();
    await page.getByRole("heading",{name:title}).waitFor();
    await key("Escape");
  }
  await page.evaluate(() => window.releaseModel());
  for (const id of ids) await card(id).waitFor();
  assert.equal(await openSaved.count(),0);
  assert.equal(await page.locator(".glassnote").count(),4);
});

it("renders italic phrases inside Chinese, Korean and Japanese text and keeps bold intact", async t => {
  const {page,key,field} = await open(t, {fallback:true});
  await key("Meta+n");
  const text = "我們明天要去臺北。 다음 서울에서 東京へ出發 我們**下午**出發";
  await field.fill(text);
  const words = ["明天","서울","京","下午"];
  for (const word of words) {
    await field.evaluate((el,word) => {
      const at = el.value.indexOf(word);
      el.setSelectionRange(at,at+word.length);
    }, word);
    await key("Meta+i");
    assert.equal(await field.evaluate(el => el.value.slice(el.selectionStart,el.selectionEnd)),word);
  }
  await key("Meta+e");
  assert.deepEqual(await page.locator("article em").allTextContents(),words);
  assert.deepEqual(await page.locator("article strong").allTextContents(),["下午"]);
  await key("Meta+e");
  await key("Meta+i");
  assert.ok((await field.inputValue()).endsWith("我們**下午**出發"));
  await key(process.platform === "darwin" ? "Meta+z":"Control+z");
  assert.ok((await field.inputValue()).endsWith("我們***下午***出發"));
});

it("renders italics beside emoji and protects an existing bold marker at the caret", async t => {
  const {page,key,field} = await open(t,{fallback:true});
  await key("Meta+n");
  const text = "**Study** 💡서울 👩‍🔬臺北💡";
  await field.fill(text);
  for (const at of [1,8]) {
    await field.evaluate((el,at) => el.setSelectionRange(at,at),at);
    await key("Meta+i");
    assert.equal(await field.inputValue(),text);
    assert.equal(await field.evaluate(el => el.selectionStart),at);
  }
  for (const word of ["서울","臺北"]) {
    await field.evaluate((el,word) => {
      const at = el.value.indexOf(word);
      el.setSelectionRange(at,at + word.length);
    },word);
    await key("Meta+i");
  }
  await key("Meta+e");
  assert.deepEqual(await page.locator("article em").allTextContents(),["서울","臺北"]);
  assert.equal(await page.locator("article strong").innerText(),"Study");
});
