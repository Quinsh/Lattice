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

// Only the desktop IPC boundary is simulated. Keep the real React app,
// storage events, Web Locks and Space lifecycle in a disposable profile.
function installHost({ gate }) {
  window.Worker = undefined;
  window.isTauri = true;
  const make = (title, identity) => ({ files: { "2026-12-12@abc": title }, identity, layout: null });
  const base = make("Starter", "1:101");
  const folders = { "": base, "/temp/base": base, "/temp/other": make("Other Space", "1:102") };
  const callbacks = [];
  const gates = {};
  const host = window.host = {
    folders, calls: [], closed: 0, release: {}, discovery: [],
    hold(command) {
      gates[command] = new Promise(resolve => {
        host.release[command] = () => { delete gates[command]; resolve(); };
      });
    },
  };
  if (gate) host.hold(gate);
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" } },
    transformCallback(handler) { return callbacks.push(handler) - 1; },
    async invoke(command, args = {}) {
      host.calls.push(command);
      if (gates[command] && !(command === "list_spaces" && args.dir === "/temp/base")) await gates[command];
      if (host.failure === command) throw Error("Read-only file system");
      const f = folders[args.dir];
      switch (command) {
        case "plugin:event|listen":
          host.quit = () => callbacks[args.handler]({ event: "tauri://close-requested", id: 1 });
          return 1;
        case "plugin:window|destroy": host.closed++; return;
        case "plugin:dialog|open": return host.cancel ? null : "/temp/base";
        case "list_spaces":
          host.discovery.push(args);
          return host.spaces ?? [["Other", "/temp/other"]];
        case "create_space": {
          host.creation = args;
          if (!folders[args.activeDir] || args.opened !== folders[args.activeDir].identity) {
            throw Error("The Space folder moved or was replaced. Reopen it before making changes.");
          }
          const dir = "/temp/new";
          folders[dir] = make("New Space note", "1:103");
          return dir;
        }
        case "read_space": return [{ ...f.files }, [], f.identity, f.layout, null];
        case "write_day":
          if (args.opened !== f.identity || (f.files[args.date] ?? null) !== args.expected) throw Error("Stale");
          f.files[args.date] = args.body;
          return;
        case "write_layout":
          if (args.opened !== f.identity || f.layout !== args.expectedRaw) throw Error("Layout changed");
          f.layout = args.body;
          return;
        case "read_semantic_cache": return null;
        case "write_semantic_cache": case "clear_semantic_cache": return;
        default: throw Error("Unexpected command " + command);
      }
    },
  };
}

async function open(t, { gate, records = {} } = {}) {
  const context = await browser.newContext({
    serviceWorkers: "block", reducedMotion: "reduce", viewport: { width: 850, height: 560 },
    storageState: { cookies: [], origins: [{ origin, localStorage:
      Object.entries(records).map(([name, value]) => ({ name, value })) }] },
  });
  const errors = [];
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("Unexpected external request");
    return route.abort();
  });
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(installHost, { gate });
  await page.goto(origin);
  const button = name => page.getByRole("button", { name, exact: true });
  const call = name => page.waitForFunction(name => window.host.calls.includes(name), name);
  const release = name => page.evaluate(name => window.host.release[name](), name);
  const capture = page.locator(".capture:enabled");
  return { page, button, call, release, capture, field: page.locator("textarea") };
}

it("offers a draft at the default folder's full path only on explicit review of the same directory", async t => {
  const key = 'lattice-draft:v1:"":old';
  const record = folder => JSON.stringify({ id: "2026-12-12@def", baseHash: null, text: "From " + folder, folder, updated: 7 });
  const foreign = 'lattice-draft:v1:"/temp/outside":new';
  const { page, field, button, capture } = await open(t, { records: {
    "lattice-dir": "/temp/other", [key]: record("1:101"), [foreign]: record("1:103"),
  } });
  await capture.waitFor();
  await button("Workspace options").click();
  assert.equal(await page.getByRole("button", { name: /Review next draft/ }).count(), 0);
  await button("Choose notes folder…").click();
  await button("Review next draft").waitFor();
  assert.equal(await field.count(), 0);
  await button("Review next draft").click();
  assert.equal(await field.inputValue(), "From 1:101");
  await page.getByText(/another path to this folder/).waitFor();
  await page.keyboard.press("Shift+Enter");
  await field.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key), null);
  assert.equal(await page.evaluate(k => localStorage.getItem(k), foreign), record("1:103"));
  assert.equal(await page.evaluate(() => host.folders[""].files["2026-12-12@def"]), "From 1:101");
});

it("vetoes Quit during an authored write and preserves later edits", async t => {
  const { page, call, release, field, capture } = await open(t, { gate: "write_day" });
  await capture.waitFor();
  await page.keyboard.press("Meta+n");
  await field.fill("Written");
  await page.keyboard.press("Meta+s");
  await call("write_day");
  await page.evaluate(() => host.quit());
  assert.equal(await page.evaluate(() => host.closed), 0);
  await page.keyboard.insertText(" and pending");
  await release("write_day");
  await page.getByText("Unsaved changes", { exact: true }).waitFor();
  assert.equal(await field.inputValue(), "Written and pending");
  assert.ok(await page.evaluate(() => Object.values(host.folders[""].files).includes("Written")));
  assert.ok(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith("lattice-draft:") &&
    JSON.parse(localStorage.getItem(k)).text === "Written and pending")));
  await page.evaluate(() => host.quit());
  assert.equal(await page.evaluate(() => host.closed), 1);
});

it("can switch Spaces while a derived cache write is stalled without weakening the Quit guard", async t => {
  const { page, call, release, field } = await open(t, { gate: "write_semantic_cache" });
  await call("write_semantic_cache");
  await page.locator(".space-picker").click();
  await page.locator(".space-result").filter({ hasText: "Other" }).click();
  await page.locator(".glassnote").filter({ hasText: "Other Space" }).waitFor({ timeout: 3000 });
  await page.keyboard.press("Meta+n");
  await field.fill("Still composing");
  await field.dispatchEvent("compositionstart", { data: "글" });
  await page.evaluate(() => host.quit());
  assert.equal(await page.evaluate(() => host.closed), 0);
  await field.dispatchEvent("compositionend", { data: "글" });
  await page.evaluate(() => host.quit());
  assert.equal(await page.evaluate(() => host.closed), 1);
  await release("write_semantic_cache");
});

it("recovers the map after a stalled desktop cache read and ignores the late response", async t => {
  const { page, call, release, capture } = await open(t, { gate: "read_semantic_cache" });
  await call("read_semantic_cache");
  await capture.waitFor();
  await page.locator(".glassnote").filter({ hasText: "Starter" }).waitFor({ timeout: 4000 });
  await release("read_semantic_cache");
  await call("write_semantic_cache");
  assert.equal(await page.locator(".glassnote").count(), 1);
});

it("allows changing folders while discovery is stalled and ignores late results from the previous root", async t => {
  const { page, call, release, button } = await open(t, { gate: "list_spaces", records: { "lattice-dir": "/temp/other" } });
  await call("list_spaces");
  await page.getByText("Opening your notes folder…").waitFor();
  await button("Choose notes folder…").click();
  await page.locator(".glassnote").getByText("Starter").waitFor();
  await release("list_spaces");
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.locator(".glassnote").innerText(), "Starter");
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-dir")), "/temp/base");
});

it("protects a more recent Undo that happens to match a slow initial disk snapshot", async t => {
  const { page, capture, release, call, field } = await open(t, { gate: "read_space" });
  const key = 'lattice-draft:v1:"":undo';
  const record = JSON.stringify({ id: "2026-12-12@abc", baseHash: "changed", text: "Starter", folder: "1:101", updated: 1 });
  await call("read_space");
  await page.evaluate(([key, record]) => localStorage.setItem(key, record), [key, record]);
  await release("read_space");
  await capture.waitFor();
  assert.equal(await field.count(), 0);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), record);
  await page.reload();
  await call("read_space");
  await page.evaluate(() => { host.folders[""].files["2026-12-12@abc"] = "Newer file"; });
  await release("read_space");
  await field.waitFor();
  assert.equal(await field.inputValue(), "Starter");
  await page.getByRole("button", { name:"Save as copy" }).waitFor();
});

it("distinguishes a pending archive from a failed one and confirms only a successful retry", async t => {
  const { page, button, release } = await open(t);
  const card = page.locator(".glassnote");
  await card.click();
  await page.waitForFunction(() => !!host.folders[""].layout);
  await page.evaluate(() => { host.hold("write_layout"); host.failure = "write_layout"; });
  await button("Archive note").click();
  const status = page.locator(".savefeedback");
  await status.filter({ hasText: "Saving changes" }).waitFor();
  assert.doesNotMatch(await status.innerText(), /Note archived/);
  await release("write_layout");
  await page.getByRole("alert").filter({ hasText:"Pin and archive changes not saved" }).waitFor();
  assert.match(await status.innerText(), /Archive not saved/);
  assert.equal(await page.evaluate(() => JSON.parse(host.folders[""].layout).notes["2026-12-12@abc"].archivedAt), undefined);
  await page.evaluate(() => { host.failure = undefined; });
  await button("Retry").click();
  await status.filter({ hasText:"Note archived" }).waitFor();
  assert(await page.evaluate(() => JSON.parse(host.folders[""].layout).notes["2026-12-12@abc"].archivedAt > 0));
  await button("Undo").click();
  await card.waitFor();
  await status.filter({ hasText:"Note restored" }).waitFor();
});

it("preserves an Undo that already matched a delayed read when a newer save reached disk first", async t => {
  const key = 'lattice-draft:v1:"":pending';
  const id = "2026-12-12@abc";
  const record = JSON.stringify({ id, baseHash: "older", text: "Starter", folder: "1:101", updated: 1 });
  const { page, capture, release, call, field } = await open(t, { gate: "read_space", records: { [key]: record } });
  await call("read_space");
  // A second writer crashed after disk commit. This first snapshot still
  // describes the original file. A second read sees the replacement.
  await release("read_space");
  await capture.waitFor();
  assert.equal(await field.count(), 0);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), record);
  await page.reload();
  await call("read_space");
  await page.evaluate(id => { host.folders[""].files[id] = "Replacement on disk"; }, id);
  await release("read_space");
  await field.waitFor();
  assert.equal(await field.inputValue(), "Starter");
  await page.getByRole("button", { name:"Save as copy" }).waitFor();
});

it("warns about unreadable recovery data without pruning it or blocking capture", async t => {
  const broken = 'lattice-draft:v1:"":broken';
  const { page, capture } = await open(t, { records:{ [broken]: '{"text":' } });
  await capture.waitFor();
  await page.getByText(/recovery draft couldn’t be read/).waitFor();
  assert.equal(await page.evaluate(key => localStorage.getItem(key), broken), '{"text":');
  await capture.click();
  await page.getByRole("textbox", {name:"Markdown source"}).waitFor();
});

it("can leave a failed file and copy save with verified local text and resume the draft", async t => {
  const { page, field, button } = await open(t);
  const saved = "Recovered in this Space 台北";
  await page.locator(".glassnote").click();
  await button("Edit Markdown").click();
  await field.fill(saved);
  await page.evaluate(() => { host.failure = "write_day"; });
  await page.keyboard.press("Shift+Enter");
  await button("Save as copy").click();
  await page.waitForFunction(() => host.calls.filter(c => c === "write_day").length === 2);
  const keep = button("Keep draft and close");
  await keep.waitFor();
  const fit = await page.locator(".paper-warning").evaluate(n =>
      n.scrollHeight <= n.clientHeight + 1 && n.scrollWidth <= n.clientWidth + 1);
  assert.ok(fit);
  await page.evaluate(() => host.quit());
  assert.equal(await page.evaluate(() => host.closed), 0);
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByText("Keep draft and close").click();
  await field.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => Object.values(host.folders[""].files)), ["Starter"]);
  await button("Review next draft").click();
  assert.equal(await field.inputValue(), saved);
  await page.keyboard.press("Shift+Enter");
  await keep.click();
  await field.waitFor({ state: "detached" });
  await page.evaluate(() => host.quit());
  assert.equal(await page.evaluate(() => host.closed), 1);
  await page.reload();
  assert.equal(await field.inputValue(), saved);
  await page.keyboard.press("Shift+Enter");
  await field.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => Object.values(host.folders[""].files)), ["Starter", saved]);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith("lattice-draft:"))), false);
});

it("cannot dismiss a failed save as a draft when the backup becomes unavailable", async t => {
  const { page, button, capture, field } = await open(t);
  await capture.click();
  await field.fill("Only living copy");
  await page.evaluate(() => { host.failure = "write_day"; });
  await page.keyboard.press("Shift+Enter");
  await button("Keep draft and close").waitFor();
  // Simulate storage evicted after Save failed and an ignored attempt to
  // rewrite. A successful setItem alone is insufficient evidence.
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith("lattice-draft:")) localStorage.removeItem(k);
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (!k.startsWith("lattice-draft:")) write.call(this, k, v);
    };
  });
  await button("Keep draft and close").click();
  await page.getByText(/Draft recovery is unavailable/).waitFor();
  assert.equal(await field.inputValue(), "Only living copy");
  assert.equal(await button("Keep draft and close").count(), 0);
  await page.evaluate(() => host.quit());
  assert.equal(await page.evaluate(() => host.closed), 0);
  await page.evaluate(() => { host.failure = undefined; });
  await button("Retry save").click();
  await field.waitFor({ state:"detached" });
  assert.ok(await page.evaluate(() => Object.values(host.folders[""].files).includes("Only living copy")));
});

for (const kind of ["new", "existing", "replaced"]) {
  it("retains a cleared " + kind + " recovery until an explicit discard", async t => {
    const key = 'lattice-draft:v1:"":clear';
    const id = kind === "new" ? "2026-12-12@caf" : "2026-12-12@abc";
    const folder = kind === "replaced" ? "1:999" : "1:101";
    const { hashContent } = await import("../../src/engine/embedder.ts");
    const record = JSON.stringify({id, folder, text: "Before redirect 🌱", updated: 5,
      baseHash: kind === "new" ? null : hashContent("Starter")});
    const { page, button, field } = await open(t, { records: { [key]: record } });
    if (kind === "replaced") await button("Review next draft").click();
    assert.equal(await field.inputValue(), "Before redirect 🌱");
    await field.selectText();
    await page.keyboard.press("Backspace");
    assert.equal(await field.inputValue(), "");
    await page.keyboard.press("Meta+s");
    await page.keyboard.press("Shift+Enter");
    assert.equal(await page.evaluate(k => localStorage.getItem(k), key), record);
    await page.keyboard.press("Escape");
    await button("Keep writing").click();
    await field.fill("Revised before clearing");
    await field.fill("");
    await page.reload();
    if (kind === "replaced") await button("Review next draft").click();
    assert.equal(await field.inputValue(), "Revised before clearing");
    await field.fill("");
    await page.keyboard.press("Escape");
    await button("Discard").click();
    await field.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(k => localStorage.getItem(k), key), null);
    assert.deepEqual(await page.evaluate(() => Object.values(host.folders[""].files)), ["Starter"]);
  });
}

it("remembers spacing by Mac folder identity when the default path is selected explicitly", async t => {
  const { page, button, capture } = await open(t);
  await capture.waitFor();
  const slider = page.getByLabel("Floating note distance");
  await button("Settings").click();
  await slider.press("End");
  await page.keyboard.press("Escape");
  await page.locator(".space-picker").click();
  await page.locator(".space-result").filter({ hasText: "Other" }).click();
  await page.locator(".glassnote").getByText("Other Space").waitFor();
  await button("Settings").click();
  assert.equal(await slider.inputValue(), "1");
  await page.keyboard.press("Escape");
  await button("Workspace options").click();
  await button("Choose notes folder…").click();
  await page.locator(".glassnote").getByText("Starter").waitFor();
  await button("Settings").click();
  assert.equal(await slider.inputValue(), "2.5");
});

for (const order of ["before", "after"]) {
  it("rechecks disk after Undo " + order + " a failed in-place save, even at the old text", async t => {
    const {page, call, release, field, button} = await open(t, { gate: "write_day" });
    const undo = () => page.keyboard.press("Meta+z");
    const copies = () => page.evaluate(() => Object.keys(localStorage)
      .filter(key => key.startsWith("lattice-draft:")).map(key => JSON.parse(localStorage.getItem(key)).text));
    await page.locator(".glassnote").click();
    await button("Edit Markdown").click();
    await field.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
    await page.keyboard.insertText(" local");
    await page.keyboard.press("Meta+s");
    await call("write_day");
    if (order === "before") await undo();
    await page.evaluate(() => { host.folders[""].files["2026-12-12@abc"] = "New external file"; });
    await release("write_day");
    await page.getByText(/Save failed/).waitFor();
    if (order === "after") await undo();
    assert.equal(await field.inputValue(), "Starter");
    assert.ok(await page.locator("[data-draft-unsafe]").count());
    assert.deepEqual(await copies(), ["Starter"]);
    assert.equal(await page.locator(".paper-foot [role=status]").textContent(), "Unsaved changes");
    await page.evaluate(() => host.quit());
    assert.equal(await page.evaluate(() => host.closed), 0);
    await button("Retry save").click();
    await page.waitForFunction(() => host.calls.filter(command => command === "write_day").length === 2);
    await page.getByText(/Save failed/).waitFor();
    assert.deepEqual(await copies(), ["Starter"]);
    await button("Save as copy").click();
    await field.waitFor({state: "detached"});
    assert.deepEqual(await page.evaluate(() => Object.values(host.folders[""].files)), ["New external file","Starter"]);
    assert.deepEqual(await copies(), []);
  });
}

it("protects the last nonempty text if a first save fails during a rewrite", async t => {
  const {page, capture, call, release, field, button} = await open(t, {gate: "write_day"});
  const text = "Only copy of this capture";
  await capture.click();
  await field.fill(text);
  await page.keyboard.press("Meta+s");
  await call("write_day");
  await field.selectText();
  await page.keyboard.press("Backspace");
  await page.evaluate(() => { host.failure = "write_day"; });
  await release("write_day");
  await page.getByText(/Save failed/).waitFor();
  assert.ok(await page.locator("[data-draft-unsafe]").count());
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Escape");
  await button("Keep writing").click();
  assert.equal(await field.inputValue(), "");
  await page.reload();
  assert.equal(await field.inputValue(), text);
  await release("write_day");
  await page.keyboard.press("Shift+Enter");
  await field.waitFor({state: "detached"});
  assert.deepEqual(await page.evaluate(() => Object.values(host.folders[""].files)), ["Starter", text]);
});

it("keeps a first capture through an accidental clearing until deliberate discard", async t => {
  const {page, capture, field, button} = await open(t);
  await capture.click();
  await field.fill("Unsaved before rewriting");
  await field.fill("");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Escape");
  await button("Keep writing").click();
  await page.reload();
  assert.equal(await field.inputValue(), "Unsaved before rewriting");
  await page.keyboard.press("Escape");
  await button("Discard").click();
  await field.waitFor({state: "detached"});
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith("lattice-draft:"))), false);
});

it("does not authorize Quit when recovery storage silently keeps only an earlier revision", async t => {
  const {page, capture, field} = await open(t);
  await capture.click();
  await field.fill("Earlier revision");
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, v) {
      if (!k.startsWith("lattice-draft:")) write.call(this, k, v);
    };
  });
  await field.fill("Latest revision");
  await page.evaluate(() => host.quit());
  assert.equal(await page.evaluate(() => host.closed), 0);
  assert.equal(await field.inputValue(), "Latest revision");
  await page.getByText(/Draft recovery is unavailable/).waitFor();
  await page.keyboard.press("Shift+Enter");
  await field.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => Object.values(host.folders[""].files)), ["Starter","Latest revision"]);
});

for (const available of [true, false]) {
  it("rechecks an evicted draft at Quit with storage " + (available ? "restored" : "blocked"), async t => {
    const {page, capture, field} = await open(t);
    await capture.click();
    await field.fill("Last revision before Quit");
    const result = await page.evaluate(async available => {
      for (const k of Object.keys(localStorage)) if (k.startsWith("lattice-draft:")) localStorage.removeItem(k);
      if (!available) {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(k, v) {
          if (k.startsWith("lattice-draft:")) throw Error("No remaining storage");
          write.call(this, k, v);
        };
      }
      await host.quit();
      return {closed: host.closed, drafts: Object.entries(localStorage)
        .filter(([k]) => k.startsWith("lattice-draft:")).map(([,v]) => JSON.parse(v).text)};
    }, available);
    assert.deepEqual(result, available ? {closed: 1, drafts: ["Last revision before Quit"]} : {closed: 0, drafts: []});
    if (!available) await page.getByText(/Draft recovery is unavailable/).waitFor();
  });
}

it("flushes a just-adjusted view during native Quit before the delayed camera write", async t => {
  const {page} = await open(t);
  await page.locator(".glassnote").waitFor();
  await page.evaluate(() => {
    const later = window.setTimeout;
    window.setTimeout = (handler, ms, ...args) => later(handler, ms === 200 ? 60_000 : ms, ...args);
  });
  await page.keyboard.press("Meta+-");
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-camera:v1:folder:1:101")), null);
  await page.evaluate(() => host.quit());
  assert.equal(await page.evaluate(() => host.closed), 1);
  assert.ok(await page.evaluate(() => localStorage.getItem("lattice-camera:v1:folder:1:101")));
});

for (const retry of ["button", "shortcut", "reopen"]) {
  it("preserves a failed Save as copy through " + retry + " retry without replacing the original", async t => {
    const {page, field, button} = await open(t);
    await page.locator(".glassnote").click();
    await button("Edit Markdown").click();
    await field.fill("Separate copy");
    await page.evaluate(() => { host.failure = "write_day"; });
    await page.keyboard.press("Shift+Enter");
    await button("Save as copy").click();
    await page.waitForFunction(() => host.calls.filter(c => c === "write_day").length === 2);
    await page.getByText(/Save failed/).waitFor();
    await field.fill("Amended copy");
    const target = await page.evaluate(() => JSON.parse(Object.entries(localStorage)
      .find(([k]) => k.startsWith("lattice-draft:"))[1]).id);
    assert.notEqual(target, "2026-12-12@abc");
    await page.evaluate(() => { host.failure = undefined; });
    if (retry === "reopen") {
      await page.reload();
      assert.equal(await field.inputValue(), "Amended copy");
      await page.keyboard.press("Shift+Enter");
    } else if (retry === "shortcut") await page.keyboard.press("Meta+s");
    else await button("Retry copy").click();
    await field.waitFor({state:"detached"});
    assert.deepEqual(await page.evaluate(() => host.folders[""].files), {
      "2026-12-12@abc": "Starter", [target]: "Amended copy",
    });
    assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith("lattice-draft:"))), false);
  });
}

it("recognizes a durable copy after interruption between writing the file and receiving a reply", async t => {
  const {page, call, release, field, capture, button} = await open(t, {gate: "read_space"});
  await call("read_space");
  await release("read_space");
  await page.locator(".glassnote").click();
  await button("Edit Markdown").click();
  await field.fill("Save separately");
  await page.evaluate(() => { host.failure = "write_day"; });
  await page.keyboard.press("Shift+Enter");
  await page.getByText(/Save failed/).waitFor();
  await page.evaluate(() => {
    host.failure = undefined;
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (name, args) => {
      const reply = await invoke(name, args);
      if (name === "write_day") {
        host.written = true;
        await new Promise(() => {});
      }
      return reply;
    };
  });
  await button("Save as copy").click();
  await page.waitForFunction(() => host.written);
  const written = await page.evaluate(() => host.folders[""].files);
  assert.deepEqual(Object.values(written), ["Starter", "Save separately"]);
  await page.reload();
  await call("read_space");
  await page.evaluate(files => { host.folders[""].files = files; }, written);
  await release("read_space");
  await capture.waitFor();
  await page.locator(".glassnote").getByText("Save separately").waitFor();
  assert.equal(await field.count(), 0);
  assert.deepEqual(await page.evaluate(() => host.folders[""].files), written);
  assert.equal(await page.evaluate(() => host.calls.includes("write_day")), false);
});

it("cycles through kept drafts when the Space remains read-only", async t => {
  const prefix = 'lattice-draft:v1:"":';
  const records = Object.fromEntries(["Older", "Newest"].map((text, i) => [
    prefix + i, JSON.stringify({ id: "2026-12-12@de" + i, baseHash: null, folder: "1:101", text, updated: i + 1 }),
  ]));
  const {page, field, button} = await open(t, {records});
  await field.waitFor();
  await page.evaluate(() => { host.failure = "write_day"; });
  for (const expected of ["Newest", "Older", "Newest", "Older"]) {
    assert.equal(await field.inputValue(), expected);
    await page.keyboard.press("Shift+Enter");
    await button("Keep draft and close").click();
    await button("Review next draft").click();
    await field.waitFor();
  }
  assert.deepEqual(await page.evaluate(prefix => Object.fromEntries(Object.entries(localStorage)
    .filter(([key]) => key.startsWith(prefix))), prefix), records);
  assert.deepEqual(await page.evaluate(() => Object.values(host.folders[""].files)), ["Starter"]);
});

it("reviews a deliberately kept Undo even when the old in-memory text is identical", async t => {
  const {page,button,field} = await open(t);
  const id = "2026-12-12@abc";
  await page.locator(".glassnote").click();
  await button("Edit Markdown").click();
  await field.evaluate(el => el.setSelectionRange(el.value.length,el.value.length));
  await page.keyboard.insertText(" local change");
  await page.evaluate(id => { host.folders[""].files[id] = "Changed elsewhere"; },id);
  await page.keyboard.press("Meta+s");
  await button("Keep draft and close").waitFor();
  await page.keyboard.press("Meta+z");
  assert.equal(await field.inputValue(),"Starter");
  await button("Keep draft and close").click();
  await field.waitFor({state:"detached"});
  await button("Review next draft").click();
  assert.equal(await field.inputValue(),"Starter");
  await button("Save as copy").click();
  await field.waitFor({state:"detached"});
  const files = await page.evaluate(() => host.folders[""].files);
  assert.equal(files[id],"Changed elsewhere");
  assert.deepEqual(Object.values(files).sort(),["Changed elsewhere","Starter"]);
});

it("only bootstraps the default notes folder on the first successful discovery", async t => {
  const {page, capture} = await open(t);
  await capture.waitFor();
  assert.equal(await page.evaluate(() => host.discovery[0].bootstrap), true);
  await page.reload();
  await capture.waitFor();
  assert.equal(await page.evaluate(() => host.discovery[0].bootstrap), false);
});

it("holds capture when the remembered Space is missing and retries discovery without bootstrapping a directory", async t => {
  const remembered = "/temp/Spaces/Seminar";
  const {page, button, call, capture, field} = await open(t, {records: {"lattice-current-space:": remembered}});
  await call("list_spaces");
  await page.getByRole("heading", {name:/Seminar.*unavailable/}).waitFor();
  const current = () => page.evaluate(() => localStorage.getItem("lattice-current-space:"));
  assert.equal(await current(), remembered);
  assert.equal(await page.evaluate(() => host.discovery[0].bootstrap), false);
  await page.keyboard.press("Meta+n");
  assert.equal(await field.count(), 0);
  assert.equal(await capture.count(), 0);
  assert.equal(await page.evaluate(() => host.calls.includes("read_space")), false);

  // A panel cancellation is not a choice to start writing in a different Space.
  await page.evaluate(() => { host.cancel = true; });
  await button("Choose notes folder…").click();
  await call("plugin:dialog|open");
  await button("Try again").waitFor();
  assert.equal(await current(), remembered);
  await page.evaluate(dir => {
    host.spaces = [["Seminar", dir]];
    host.folders[dir] = host.folders["/temp/other"];
  }, remembered);
  await button("Try again").press("Enter");
  await page.locator(".space-picker").filter({hasText:"Seminar"}).waitFor();
  await page.locator(".glassnote").getByText("Other Space").waitFor();
  assert.equal(await field.count(), 0);
  assert.equal(await current(), remembered);
  assert.equal(await page.evaluate(() => host.calls.filter(cmd => cmd === "read_space").length), 1);
  assert.equal(await page.evaluate(() => host.folders[""].layout), null);
});

it("opens a different Space from startup recovery only after an explicit choice", async t => {
  const records = {"lattice-current-space:": "/temp/Spaces/Unavailable"};
  const {page, button, capture, field} = await open(t, {records});
  await button("Try again").click();
  await page.waitForFunction(() => host.calls.filter(name => name === "list_spaces").length === 2);
  await button("Other").click();
  await capture.waitFor();
  await page.keyboard.press("Meta+n");
  await field.fill("Saved in Other");
  await page.keyboard.press("Shift+Enter");
  await field.waitFor({state:"detached"});
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-current-space:")), "/temp/other");
  assert.deepEqual(await page.evaluate(() => Object.values(host.folders[""].files)), ["Starter"]);
  assert.deepEqual(await page.evaluate(() => Object.values(host.folders["/temp/other"].files)), ["Other Space", "Saved in Other"]);
  await page.reload();
  await page.locator(".space-picker").filter({hasText:"Other"}).waitFor();
  await page.locator(".glassnote").getByText("Other Space").waitFor();
});

it("shows a folder chooser error in Workspace options and leaves it ready to retry", async t => {
  const {page, button, capture} = await open(t);
  await capture.waitFor();
  await page.evaluate(() => { host.failure = "plugin:dialog|open"; });
  await button("Workspace options").click();
  const choose = button("Choose notes folder…");
  await choose.click();
  const options = page.getByRole("dialog", {name:"Workspace options"});
  const alert = options.getByRole("alert");
  await alert.filter({hasText:"Read-only file system"}).waitFor();
  assert.ok(await choose.evaluate(el => el === document.activeElement));
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-dir")), null);
  await page.evaluate(() => { host.failure = undefined; host.cancel = true; });
  await choose.click();
  await alert.waitFor({state:"hidden"});
  assert.ok(await options.isVisible());
  await page.evaluate(() => { host.cancel = false; });
  await choose.click();
  await options.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-dir")), "/temp/base");
});

it("reopens the current Space from the picker to review changes made outside Lattice", async t => {
  const {page, capture} = await open(t);
  await capture.waitFor();
  await page.locator(".glassnote").getByText("Starter").waitFor();
  await page.evaluate(() => { host.folders[""].files["2026-12-12@abc"] = "External revision"; });
  await page.locator(".space-picker").click();
  await page.locator('.space-result[aria-current="true"]').click();
  await page.locator(".glassnote").getByText("External revision").waitFor();
  assert.equal(await page.evaluate(() => host.calls.filter(name => name === "read_space").length), 2);
});

it("keeps a pending folder panel exclusive and restores focus on cancellation", async t => {
  const panel = "plugin:dialog|open";
  const {page, capture, button, call, field, release} = await open(t, {gate:panel});
  await capture.waitFor();
  await button("Workspace options").click();
  const picker = button("Choose notes folder…");
  await picker.click();
  await call(panel);
  await page.keyboard.press("Meta+n");
  assert.equal(await field.count(), 0);
  assert.equal(await page.locator(".shell").getAttribute("aria-busy"), "true");
  await page.evaluate(() => { host.cancel = true; });
  await release(panel);
  await page.locator('.shell[aria-busy="false"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === "Choose notes folder…");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({state:"hidden"});
  await page.keyboard.press("Meta+n");
  await field.fill("Only after the panel closes");
  assert.equal(await field.inputValue(), "Only after the panel closes");
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-dir")), null);
});

it("keeps late discovery behind an open folder panel and retries on cancel", async t => {
  const panel = "plugin:dialog|open";
  const {page, call, button, release, capture, field} = await open(t, {gate:"list_spaces"});
  await call("list_spaces");
  await page.evaluate(name => { host.hold(name); host.cancel = true; }, panel);
  await button("Choose notes folder…").click();
  await call(panel);
  await release("list_spaces");
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.keyboard.press("Meta+n");
  assert.equal(await capture.count(), 0);
  assert.equal(await field.count(), 0);
  await release(panel);
  await capture.waitFor();
  await page.locator(".glassnote").getByText("Starter").waitFor();
});

it("restores the camera by Mac folder identity when the default path is selected explicitly", async t => {
  const {page, button} = await open(t);
  await page.locator(".glassnote").waitFor();
  await page.keyboard.press("Meta+=");
  await page.waitForFunction(() => localStorage.getItem("lattice-camera:v1:folder:1:101"));
  const camera = () => page.locator(".space-content").evaluate(el => el.style.transform);
  const before = await camera();
  await button("Workspace options").click();
  await button("Choose notes folder…").click();
  await page.waitForFunction(() => host.calls.filter(name => name === "read_space").length === 2);
  await page.locator(".glassnote").waitFor();
  assert.equal(await camera(), before);
  await page.evaluate(() => { host.folders[""].identity = "1:900"; });
  await button("Workspace options").click();
  await button("Reload from disk").click();
  await page.waitForFunction(() => host.calls.filter(name => name === "read_space").length === 3);
  await page.locator(".glassnote").waitFor();
  assert.notEqual(await camera(), before);
});

it("checks the active folder identity when creating a Space and keeps the picker on conflict", async t => {
  const { page, button, capture } = await open(t, { records: { "lattice-current-space:": "/temp/other" } });
  await capture.waitFor();
  await page.locator(".space-picker").filter({hasText:"Other"}).click();
  await page.getByLabel("New Space name").fill("Design");
  await page.evaluate(() => { window.host.folders["/temp/other"].identity = "1:202"; });
  await button("Create").click();
  await page.getByText(/folder moved or was replaced/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.host.creation), {
    dir:"", activeDir:"/temp/other", opened:"1:102", name:"Design",
  });
  assert.equal(await page.evaluate(() => window.host.folders["/temp/new"]),undefined);
  await page.evaluate(() => { window.host.folders["/temp/other"].identity = "1:102"; });
  await button("Create").click();
  await page.locator(".space-picker").filter({hasText:"Design"}).waitFor();
  await page.getByRole("button",{name:"New Space note",exact:true}).waitFor();
});

it("still allows explicit Space choice after failed folder picker in missing Space recovery", async t => {
  const records = {"lattice-current-space:": "/temp/Spaces/Unavailable"};
  const { page, button, capture } = await open(t, {records});
  await button("Other").waitFor();
  await page.evaluate(() => { host.failure = "plugin:dialog|open"; });
  await button("Choose notes folder…").click();
  await page.getByText("Read-only file system").waitFor();
  await page.evaluate(() => { host.failure = undefined; });
  await button("Other").click();
  await capture.waitFor();
  await page.locator(".space-picker").filter({hasText:"Other"}).waitFor();
});

it("ignores late Space discovery replies when an editor has since opened",async t=>{
  const {page,capture,button,release,field}=await open(t);
  await capture.waitFor();
  await page.evaluate(()=>host.hold("list_spaces"));
  await page.locator(".space-picker").click();
  await page.getByText("Loading Spaces…").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+n");
  await field.fill("Pending, do not hide");
  await release("list_spaces");
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await field.inputValue(),"Pending, do not hide");
  assert.equal(await page.evaluate(()=>host.calls.filter(c=>c==="read_space").length),1);
  await page.keyboard.press("Shift+Enter");
  await field.waitFor({state:"hidden"});
  assert.ok(await page.evaluate(()=>Object.values(host.folders[""].files).includes("Pending, do not hide")));
});
for(const gate of ["read_semantic_cache","read_space"]) it("isolates the last selected Space after a delayed "+gate+" and three switches",async t=>{
  const {page,call,capture,button,release,field}=await open(t,{gate});
  await call(gate);
  const choose=async text=>{
    await page.locator(".space-picker").click();
    await page.locator(".space-result").getByText(text,{exact:true}).click();
    await page.locator(".space-picker").getByText(text,{exact:true}).waitFor();
  };
  for(const target of ["Other","Space","Other"]) await choose(target);
  await release(gate);
  await capture.waitFor();
  await page.locator(".glassnote").getByText("Other Space",{exact:true}).waitFor();
  await page.keyboard.press("Meta+n");
  await field.fill("Pending in Other");
  await page.keyboard.press("Shift+Enter");
  await field.waitFor({state:"hidden"});
  await choose("Space");
  await page.locator(".glassnote").getByText("Starter",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>Object.values(host.folders[""].files)),["Starter"]);
  assert.deepEqual(await page.evaluate(()=>Object.values(host.folders["/temp/other"].files)),["Other Space","Pending in Other"]);
  assert.equal(await page.locator(".glassnote").count(),1);
});

it("keeps Space creation unavailable during stalled or failed discovery and retries in place", async t => {
  const { page, button, capture, release } = await open(t);
  await capture.waitFor();
  await page.evaluate(() => host.hold("list_spaces"));
  await page.locator(".space-picker").click();
  const name = page.getByRole("textbox", { name: "New Space name" });
  await name.fill("Seminar");
  await page.getByText("Loading Spaces…").waitFor();
  assert.ok(await button("Create").isDisabled());
  await name.press("Enter");
  assert.equal(await page.evaluate(() => host.calls.filter(cmd => cmd === "list_spaces").length), 2);
  await page.evaluate(() => { host.failure = "list_spaces"; });
  await release("list_spaces");
  await page.getByText(/Read-only file system/).waitFor();
  assert.ok(await button("Create").isDisabled());
  await page.evaluate(() => { host.failure = null; });
  await button("Try again").click();
  await button("Other").waitFor();
  assert.equal(await name.inputValue(), "Seminar");
  await button("Create").click();
  await page.locator(".space-picker").getByText("Seminar").waitFor();
  assert.equal(await page.evaluate(() => host.calls.filter(cmd => cmd === "create_space").length), 1);
});

it("a stalled name check cannot keep the app inert or create a Space after timeout", async t => {
  const { page, button, capture, release, field } = await open(t);
  await capture.waitFor();
  await page.locator(".space-picker").click();
  await button("Other").waitFor();
  await page.getByLabel("New Space name").fill("Stale");
  await page.evaluate(() => host.hold("list_spaces"));
  await button("Create").click();
  await page.getByText(/check existing Space names/).waitFor({timeout:6500});
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+n");
  await field.fill("Continue here");
  await release("list_spaces");
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.evaluate(() => host.calls.includes("create_space")), false);
  assert.equal(await field.inputValue(), "Continue here");
});
