import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

let browser, server, origin;
before(async () => {
  server = await preview({configFile:false, logLevel:"error", preview:{host:"127.0.0.1", port:0}});
  origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const id = i => "2026-12-01@" + i;

// Deliver worker replies on demand. East/West have orthogonal vectors, so a
// completed edit must actually move its follower to the opposite pin.
function controlledWorker() {
  window.waiting = [];
  window.resume = () => {
    window.hold = false;
    for (const complete of window.waiting.splice(0)) complete();
  };
  window.Worker = class {
    postMessage({type, id, modelId, texts}) {
      if (type === "init") return this.onmessage({data:{type:"ready", modelId}});
      const vectors = texts.map(text => {
        const vector = Array(384).fill(0);
        vector[/east/i.test(text) ? 1 : 0] = 1;
        return vector;
      });
      const complete = () => this.onmessage({data:{type:"result", id, vectors}});
      if (window.hold) window.waiting.push(complete);
      else complete();
    }
    terminate() {}
  };
  const put = IDBObjectStore.prototype.put;
  window.writes = [];
  IDBObjectStore.prototype.put = function(...args) {
    if (this.name === "semantic-cache") window.writes.push(JSON.parse(args[0]));
    return put.apply(this, args);
  };
}

async function open(t, texts, pins = [], reducedMotion = "reduce") {
  const files = Object.fromEntries(texts.map((text, i) => [id(i), text]));
  const notes = Object.fromEntries(texts.map((_, i) => [id(i), {
    id:id(i), date:"2026-12-01", captureOrder:i+1, createdAt:1, updatedAt:1,
    pinned:!!pins[i], ...(pins[i] && {x:pins[i][0], y:pins[i][1]}),
  }]));
  const page = await browser.newPage({
    viewport:{width:850, height:560}, reducedMotion, serviceWorkers:"block",
    storageState:{cookies:[], origins:[{origin, localStorage:[
      {name:"lattice-days", value:JSON.stringify(files)},
      {name:"lattice-layout:", value:JSON.stringify({version:1, nextCaptureOrder:texts.length+1, notes})},
      {name:"lattice-stars", value:"false"},
    ]}]},
  });
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.context().route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("Nonlocal request");
    return route.abort();
  });
  t.after(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });
  await page.addInitScript(controlledWorker);
  await page.goto(origin);
  const card = i => page.locator('[data-note-id="' + id(i) + '"]');
  const key = k => page.keyboard.press(k);
  const button = name => page.getByRole("button", {name, exact:true});
  await page.locator(".capture:enabled").waitFor();
  if (texts.length) await card(0).waitFor();
  const save = async text => {
    await page.locator("textarea").fill(text);
    await key("Shift+Enter");
    await page.locator("textarea").waitFor({state:"hidden"});
  };
  const resume = async () => {
    await page.evaluate(() => window.resume());
    await page.locator(".savefeedback").waitFor({state:"hidden"});
  };
  return {page, key, button, card, save, resume};
}

const position = card => card.evaluate(el => el.style.transform);
const center = async card => {
  const { x, y, width, height } = await card.boundingBox();
  return {x:x + width / 2, y:y + height / 2};
};

it("releases a linked card past two fixed blockers and remembers its destination", async t => {
  const {page, card, key} = await open(t,
    ["Course agenda A", "Course agenda B", "# East gate", "[[East gate]] tickets"],
    [[0,-19],[0,19],[260,0],[-92,10]], "no-preference");
  const pins = () => Promise.all([0, 1, 2].map(i => position(card(i))));
  const fixed = await pins();
  await page.waitForFunction(() => window.writes.at(-1)?.settledLayout);
  const initial = await page.evaluate(() => window.writes.at(-1).settledLayout);
  await card(3).focus();
  await key("p");
  await page.waitForFunction(previous => window.writes.some(cache =>
    cache.settledLayout && cache.settledLayout !== previous), initial);
  const x = (await center(card(3))).x;
  assert.ok(x > ((await center(card(1))).x + (await center(card(2))).x) / 2);
  assert.deepEqual(await pins(), fixed);
  const after = await position(card(3));
  await page.reload();
  await card(3).waitFor();
  assert.equal(await position(card(3)), after);
  assert.deepEqual(await pins(), fixed);
});

it("shows successive saved edits, task filters and captures without writing provisional geometry", async t => {
  const {page, card, key, button, save, resume} = await open(t,
    ["West", "East", "West original"], [[-400,0],[400,0]]);
  await page.waitForFunction(() => window.writes.length > 0);
  const original = await position(card(2));
  assert.ok((await center(card(2))).x < 425);
  await page.evaluate(() => { window.hold = true; window.writes = []; });
  await card(2).click();
  await button("Edit Markdown").click();
  await save("- [x] East revised");
  await page.waitForFunction(() => window.waiting.length > 0);
  assert.equal(await card(2).getAttribute("aria-label"), "Completed task, East revised");
  assert.equal(await position(card(2)), original);
  await key("Meta+n");
  await save("East companion");
  await page.waitForFunction(() => window.waiting.length > 1);
  await page.locator(".glassnote").filter({hasText:"East companion"}).waitFor();
  assert.equal(await position(card(2)), original);
  await button("Workspace options").click();
  await page.getByLabel("Completed tasks", {exact:true}).uncheck();
  await key("Escape");
  assert.equal(await card(2).count(), 0);
  assert.equal(await page.locator(".glassnote").count(), 3);
  await page.locator(".filter-count").click();
  await card(2).locator(".struck").waitFor();
  await page.waitForTimeout(150); // Let a provisional 100 ms cache write surface.
  assert.equal(await page.evaluate(() => window.writes.length), 0);
  await resume();
  assert.ok((await center(card(2))).x > 425);
  const final = await position(card(2));
  await page.waitForFunction(() => window.writes.some(cache =>
    cache.settledLayout && Object.keys(cache.entries).length === 4));
  await page.reload();
  await card(2).waitFor();
  assert.equal(await position(card(2)), final);
});

for (const reducedMotion of ["reduce", "no-preference"]) {
  it("keeps a drag under the pointer through first inference and a rebuild (" + reducedMotion + ")", async t => {
    const {page, key, button, save, resume} = await open(t, [], [], reducedMotion);
    const card = page.locator(".glassnote");
    for (const first of [true, false]) {
      await page.evaluate(() => { window.hold = true; });
      if (first) {
        await key("Meta+n");
        await save("West capture");
      } else {
        await button("Workspace options").click();
        await button("Rebuild semantic cache").click();
      }
      await page.waitForFunction(() => window.waiting.length > 0);
      const {x,y} = await center(card);
      const dx = first ? 100 : -120;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx / 2, y + 40, {steps:4});
      await page.locator(".glassnote.dragging").waitFor();
      await resume();
      assert.match(await card.getAttribute("class"), /dragging/);
      await page.mouse.move(x + dx, y + 40, {steps:4});
      await page.mouse.up();
      await page.locator(".glassnote.pinned").waitFor();
      const end = await center(card);
      assert.ok(Math.abs(end.x - x - dx) < 1 && Math.abs(end.y - y - 40) < 1);
      await page.waitForFunction(first => {
        const stored = Object.values(JSON.parse(localStorage.getItem("lattice-layout:")).notes)[0];
        return stored.pinned && stored.x === (first ? 50 : -10) && stored.y === (first ? -20 : -40);
      }, first);
      assert.equal(await page.locator(".paper-backdrop[open]").count(), 0);
    }
  });
}

it("runs a deferred graph after Escape without committing the interrupted drag", async t => {
  const {page, card, key, button, save, resume} = await open(t,
    ["West", "East", "West original"], [[-400,0],[400,0]]);
  await page.evaluate(() => { window.hold = true; });
  await card(2).click();
  await button("Edit Markdown").click();
  await save("East revised");
  await page.waitForFunction(() => window.waiting.length > 0);
  const {x,y} = await center(card(2));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y + 30, {steps:4});
  await page.locator(".glassnote.dragging").waitFor();
  await resume();
  assert.match(await card(2).getAttribute("class"), /dragging/);
  await key("Escape");
  await page.mouse.up();
  assert.ok((await center(card(2))).x > 425);
  assert.equal(await page.locator(".glassnote.pinned").count(), 2);
  assert.equal(await page.locator(".paper-backdrop[open]").count(), 0);
});

it("keeps the arrow-focused card clear of the header on keyboard zoom and leaves Fit intact", async t => {
  const {page, card, key} = await open(t, ["Center", "North", "South"], [[0,0],[0,260],[0,-260]]);
  const initial = await card(1).boundingBox();
  for (let i = 0; i < 14 && !await page.locator(".glassnote:focus").count(); i++) await key("Tab");
  await key("ArrowUp");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.noteId), id(1));
  for (const modifier of ["Meta", "Control"]) {
    await key(modifier + "+=");
    const box = await card(1).boundingBox();
    assert.ok(box.width > initial.width);
    assert.ok(box.y > 50 && box.y + box.height < 490);
  }
  await key("Meta+0");
  assert.deepEqual(await card(1).boundingBox(), initial);
});

it("keeps threads aligned through fit, pan, zoom, a direct drag and Escape", async t => {
  const { page, card, key, button } = await open(t, ["West one", "West two"], [[-165, 35], [165, -35]]);
  const mouse = page.mouse;
  async function aligned() {
    await page.locator(".threads line").first().waitFor({ state: "attached" });
    const error = await page.evaluate(() => {
      const line = document.querySelector(".threads line");
      const screen = line.getScreenCTM();
      const endpoints = [1, 2].map(i => new DOMPoint(
        line["x" + i].baseVal.value, line["y" + i].baseVal.value,
      ).matrixTransform(screen));
      return Math.max(...Array.from(document.querySelectorAll(".glassnote"), c => {
        const r = c.getBoundingClientRect();
        return Math.min(...endpoints.map(p => Math.hypot(p.x - r.x - r.width / 2, p.y - r.y - r.height / 2)));
      }));
    });
    assert(error < .1, "line endpoints missed the cards by " + error + " px");
  }
  await card(0).hover();
  await aligned();
  await mouse.move(425, 130);
  await mouse.down();
  await mouse.move(445, 142, { steps: 4 });
  await mouse.up();
  await mouse.wheel(0, 140);
  await card(0).hover();
  await aligned();
  const a = await center(card(0)), b = await center(card(1));
  await mouse.down();
  await mouse.move(a.x + 85, a.y + 26, { steps: 5 });
  await page.locator(".glassnote.dragging").waitFor();
  await aligned();
  assert.deepEqual(await center(card(1)), b);
  await key("Escape");
  await mouse.up();
  await card(0).hover();
  await aligned();
  assert.deepEqual(await center(card(0)), a);
  await button("Fit all notes").click();
  await card(1).hover();
  await aligned();
});

it("reads tiny cards without moving the camera, stealing a click or covering the source", async t => {
  const {page, card, key} = await open(t,
    ["# 左邊\n\n" + "臺北 산책 ".repeat(200), "- [ ] East task"], [[-820, 240], [820,-240]]);
  const peek = page.locator(".card-peek");
  const camera = () => page.locator(".space-content").getAttribute("style");
  const initial = await camera();
  const box = await card(0).boundingBox();
  assert.equal(await card(0).getAttribute("title"), null);
  await card(0).hover();
  assert.equal(await peek.count(), 0);
  await peek.waitFor();
  assert.match(await peek.innerText(), /左邊/);
  const rect = await peek.boundingBox();
  assert.ok(rect.x > box.x + box.width && rect.x + rect.width <= 850 - 12);
  assert.ok(rect.y >= 52 && rect.y + rect.height <= 560 - 70 && rect.height < 260);
  assert.equal(await peek.getAttribute("aria-hidden"), "true");
  assert.equal(await camera(), initial);
  await key("Escape");
  await peek.waitFor({state:"hidden"});
  await page.mouse.move(17,85);
  for (let i = 0; i < 14 && !await page.locator(".glassnote:focus").count(); i++) await key("Tab");
  await key("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.noteId), id(1));
  assert.match(await peek.innerText(), /Pinned · Task/);
  const east = await card(1).boundingBox();
  const eastPreview = await peek.boundingBox();
  assert.ok(eastPreview.x + eastPreview.width < east.x);
  assert.equal(await camera(), initial);
  await key("Meta+f");
  await page.getByRole("combobox").waitFor();
  await peek.waitFor({state:"hidden"});
  await key("Escape");
  await peek.waitFor();
  await key("Enter");
  await page.locator(".paper-backdrop[open]").waitFor();
  assert.equal(await peek.count(), 0);
});

it("drops a delayed preview while dragging or zooming and keeps native titles at reading scale", async t => {
  const {page, card, key} = await open(t, ["West note", "East note"], [[-620,0],[620,0]]);
  const peek = page.locator(".card-peek");
  await card(0).hover();
  await peek.waitFor();
  await page.mouse.down();
  await peek.waitFor({state:"hidden"});
  const start = await center(card(0));
  await page.mouse.move(start.x + 16, start.y + 12, {steps:3});
  await page.locator(".glassnote.dragging").waitFor();
  assert.equal(await peek.count(), 0);
  await key("Escape");
  await page.mouse.up();
  await page.mouse.move(15,120);
  await card(0).hover();
  await peek.waitFor();
  await page.mouse.wheel(0, -1200);
  await peek.waitFor({state:"hidden"});
  await page.waitForFunction(() => !!document.querySelector(".glassnote").title);
  assert.match(await card(0).getAttribute("title"), /West note/);
});

it("enters the map from the background and uses one Tab stop for all cards", async t => {
  const {page, card, key} = await open(t, ["West", "Center", "East"], [[-620,0],[0,0],[620,0]]);
  const active = () => page.evaluate(() => document.activeElement.dataset.noteId);
  const tabStops = () => page.locator(".glassnote[tabindex='0']").count();
  assert.equal(await tabStops(), 1);
  await key("Shift+ArrowLeft");
  assert.equal(await active(), undefined);
  await key("ArrowRight");
  assert.equal(await active(), id(1));
  await key("ArrowRight");
  assert.equal(await active(), id(2));
  assert.equal(await tabStops(), 1);
  assert.equal(await card(2).getAttribute("tabindex"),"0");
  await key("Tab");
  assert.ok(await page.locator(".capture:focus").count());
  await key("Shift+Tab");
  assert.equal(await active(), id(2));
  await key("ArrowLeft");
  await key("Enter");
  await page.getByRole("article").getByText("Center").waitFor();
  await key("Escape");
  await key("Escape");
  assert.equal(await active(),undefined);
  await key("Enter");
  const editor = page.getByRole("textbox",{name:"Markdown source"});
  await editor.fill("Sketch");
  await key("ArrowLeft");
  assert.equal(await editor.evaluate(el => el.selectionStart),5);
  assert.equal(await active(),undefined);
});

it("fades crowded inferred threads only at overview scale, leaving explicit links alone", async t => {
  const count = 24;
  const texts = ["Hub\n\n[[" + id(count+1) + "]]", ...Array(count).fill("Neighbor"), "East anchor"];
  const pins = texts.map((_,i) => [190 * (i-12), 0]);
  const {page, card, key} = await open(t, texts, pins);
  await card(0).focus();
  const layer = page.locator(".threads .inferred");
  const opacity = () => layer.evaluate(el => Number(getComputedStyle(el).opacity));
  assert.equal(await page.locator(".threads.distant").count(),1);
  assert.equal(await layer.locator("line").count(),count);
  assert.equal(await page.locator(".threads > g > line").count(),1);
  assert.ok(await opacity() < 1);
  for (let i=0; i<6; i++) await key("Meta+=");
  assert.equal(await opacity(),1);
  assert.equal(await page.locator(".threads line").count(),count + 1);
});

it("settles keyboard pins to the same clear layout with both motion preferences and after reload", async t => {
  const texts = Array.from({ length: 38 }, (_, i) => "West " + (i + 1) + (i % 3 === 0 ? "\n\nA longer observation" : ""));
  const pin = async preference => {
    const { page, key, card } = await open(t, texts, [], preference);
    await page.waitForFunction(() => window.writes.some(c => c.settledLayout));
    const geometry = () => page.locator(".glassnote").evaluateAll(nodes => nodes.map(el => el.style.transform));
    const before = await geometry();
    await card(2).focus();
    await key("p");
    await key("Escape");
    await page.waitForFunction(() => window.writes.some(c => c.settledLayout &&
      c.settledLayout !== window.writes[0].settledLayout));
    assert.equal(await page.locator(".glassnote.pinned").count(), 1);
    const after = await geometry();
    assert.notDeepEqual(before, after);
    assert.equal(after[2], before[2]);
    assert.equal(await page.locator(".glassnote").evaluateAll(nodes => {
      const r = nodes.map(n => n.getBoundingClientRect());
      return r.some((a, i) => r.slice(0, i).some(b =>
        Math.min(a.right,b.right) > Math.max(a.left,b.left) &&
        Math.min(a.bottom,b.bottom) > Math.max(a.top,b.top)));
    }), false);
    await page.reload();
    await card(2).waitFor();
    assert.deepEqual(await geometry(), after);
    return after;
  };
  assert.deepEqual(await pin("no-preference"), await pin("reduce"));
});

it("offers a way back to offscreen notes without losing a manual view on Undo or filtering", async t => {
  const { page, key, card, button } = await open(t, ["West orchard", "- [ ] East ticket"], [[-750,0],[750,0]]);
  const fit = button("Bring notes into view");
  const zoom = async () => {
    const {x, y} = await center(card(0));
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -860);
    await page.waitForFunction(() => document.querySelectorAll(".glassnote")[1].getBoundingClientRect().left > innerWidth);
  };
  await zoom();
  const near = await card(0).boundingBox();
  assert.equal(await fit.count(), 0);
  await button("Workspace options").click();
  await page.getByLabel("Notes", {exact:true}).uncheck();
  await key("Escape");
  await fit.waitFor();
  await page.locator(".filter-count").click();
  await fit.waitFor({ state:"hidden" });
  assert.deepEqual(await card(0).boundingBox(), near);
  await card(0).click();
  await button("Archive note").click();
  await fit.waitFor();
  await button("Undo").click();
  await fit.waitFor({ state:"hidden" });
  assert.deepEqual(await card(0).boundingBox(), near);
  await button("Auto place").click();
  await button("Undo").waitFor();
  await fit.click();
  await fit.waitFor({ state:"hidden" });
  for (const i of [0, 1]) {
    const {x,y} = await center(card(i));
    assert(x > 0 && x < 850 && y > 50 && y < 494);
  }
  await button("Undo").click();
  await zoom();
  await button("Workspace options").click();
  await page.getByLabel("Notes", {exact:true}).uncheck();
  await key("Escape");
  await fit.waitFor();
  await key("Meta+0");
  assert.equal(await fit.count(), 0);
  assert.equal(await card(0).count(), 0);
  assert.equal((await center(card(1))).x, 425);
});

it("protects a new capture even when a previous card still holds the pointer and backup is unavailable", async t => {
  for (const drag of [false, true]) {
    const { page, card, key } = await open(t, ["Original"]);
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k, v) {
        if (k.startsWith("lattice-draft:")) throw Error("Storage full");
        set.call(this, k, v);
      };
    });
    const { x, y } = await center(card(0));
    await page.mouse.move(x, y);
    await page.mouse.down();
    if (drag) await page.mouse.move(x + 50, y);
    await key("Meta+n");
    const field = page.locator("textarea");
    await field.fill("Important capture");
    await page.locator(".paper-warning").waitFor();
    await page.mouse.up();
    assert.equal(await field.inputValue(), "Important capture");
    assert.equal(await page.locator(".glassnote.pinned").count(), 0);
    await key("Shift+Enter");
    await page.locator(".glassnote").filter({ hasText: "Important capture" }).waitFor();
    assert.equal(await card(0).innerText(), "Original");
  }
});

it("moves a settled pin's isolated group without disturbing another group, in both motion modes and on reload", async t => {
  const move = async reducedMotion => {
    const texts = ["West orchard", "East gate",
      ...Array.from({ length: 18 }, (_, i) => (i % 2 ? "East gate " : "West orchard ") + (i + 1))];
    const { page, card } = await open(t, texts, [[-1200,0],[1200,0]], reducedMotion);
    await page.waitForFunction(() => window.writes.at(-1)?.settledLayout);
    const signature = await page.evaluate(() => window.writes.at(-1).settledLayout);
    const geometry = () => page.locator(".glassnote").evaluateAll(cards => cards.map(el =>
      el.style.transform.match(/-?[\d.]+/g).slice(0, 2).map(Number)));
    const original = await geometry();
    const { x, y } = await center(card(0));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 6, y, { steps: 3 });
    if (reducedMotion === "no-preference") {
      await page.waitForFunction(x => Number(document.querySelectorAll(".glassnote")[2]
        .style.transform.match(/-?[\d.]+/)[0]) !== x, original[2][0]);
      assert.deepEqual((await geometry()).filter((_, i) => i % 2), original.filter((_, i) => i % 2));
    }
    await page.mouse.up();
    await page.waitForFunction(before => window.writes.at(-1)?.settledLayout &&
      window.writes.at(-1).settledLayout !== before, signature);
    const after = await geometry();
    const dx = after[0][0] - original[0][0];
    assert.ok(dx > 0);
    for (const [i, [x, y]] of original.entries()) {
      assert.ok(Math.abs(after[i][0] - x - (i % 2 ? 0 : dx)) < .001);
      assert.equal(after[i][1], y);
    }
    await page.reload();
    await card(0).waitFor();
    assert.deepEqual(await geometry(), after);
    return after;
  };
  assert.deepEqual(await move("no-preference"), await move("reduce"));
});

it("restores a pin's displaced followers after a live drag returns home and leaves Fit active", async t => {
  const { page, card } = await open(t,
    ["West orchard", "East gate", "[[West orchard]] pruning"], [[-580,0],[580,0]], "no-preference");
  await page.waitForFunction(() => window.writes.length > 0);
  const original = await position(card(2));
  const { x, y } = await center(card(0));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 660, y + 60, { steps: 6 });
  await page.waitForFunction(() => document.querySelectorAll(".glassnote")[2].getBoundingClientRect().x > 400);
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.up();
  await page.locator(".glassnote.dragging").waitFor({ state:"hidden" });
  assert.equal(await position(card(2)), original);
  assert.equal(await page.evaluate(() => localStorage.getItem("lattice-camera:v1:")), null);
  await page.reload();
  await card(2).waitFor();
  assert.equal(await position(card(2)), original);
});

it("keeps the original manual camera after cancelling a drag from search", async t => {
  const { page, key, card } = await open(t, ["West orchard", "East gate"], [[-580,0],[580,0]]);
  const a = await center(card(0));
  await page.mouse.move(a.x, a.y);
  await page.mouse.wheel(0, -600);
  await page.waitForFunction(() => localStorage.getItem("lattice-camera:v1:"));
  const camera = () => page.locator(".space-content").evaluate(el => el.style.transform);
  const initial = await camera();
  await key("Meta+f");
  await page.getByRole("combobox").fill('"East gate"');
  await card(1).and(page.locator(".search-focus")).waitFor();
  assert.notEqual(await camera(), initial);
  const b = await center(card(1));
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.mouse.move(b.x + 30, b.y + 50, { steps:3 });
  await page.locator(".glassnote.dragging").waitFor();
  await key("Escape");
  await page.mouse.up();
  assert.equal(await camera(), initial);
  await page.reload();
  await card(1).waitFor();
  assert.equal(await camera(), initial);
});

it("keeps the grabbed point under the pointer if Auto place finishes during a hold", async t => {
  const { page, card, button } = await open(t,
    ["West orchard", "East gate", "[[West orchard]] pruning"], [[-580,0],[580,0]], "no-preference");
  const a = await center(card(0));
  await page.mouse.move(a.x, a.y);
  await button("Auto place").evaluate(el => el.click());
  await page.mouse.down();
  await button("Undo").waitFor();
  assert(Math.abs((await center(card(0))).x - a.x) > 80);
  await page.mouse.move(a.x + 100, a.y + 70, { steps: 4 });
  await page.locator(".glassnote.dragging").waitFor();
  await page.mouse.up();
  const result = await center(card(0));
  assert(Math.hypot(result.x - a.x - 100, result.y - a.y - 70) < 1, JSON.stringify(result));
});

it("records the spacing used by a synchronous layout so reopening never solves it again", async t => {
  const { page, key, card, button } = await open(t,
    ["West orchard", "East gate", "[[West orchard]] pruning", "Travel by subway", "Water lilies", "East tickets"],
    [[-400,0],[400,0]]);
  const signature = () => page.evaluate(() => window.writes.at(-1)?.settledLayout);
  const geometry = () => page.locator(".glassnote").evaluateAll(nodes => nodes.map(el => el.style.transform));
  await page.waitForFunction(() => window.writes.at(-1)?.settledLayout);
  const initial = await signature();
  await key("Meta+,");
  await page.getByLabel("Floating note distance").press("End");
  await key("Escape");
  await page.waitForFunction(previous => window.writes.at(-1)?.settledLayout !== previous, initial);
  const adjusted = await geometry();
  await page.reload();
  await card(0).waitFor();
  assert.deepEqual(await geometry(), adjusted);
  await button("Settings").click();
  await button("Reset").click();
  await key("Escape");
  await page.waitForFunction(expected => window.writes.at(-1)?.settledLayout === expected, initial);
  const reset = await geometry();
  assert.deepEqual(reset.slice(0, 2), adjusted.slice(0, 2), "Reset moved untouched manual pins");
  assert.equal(await button("Undo").count(), 0);
  await page.reload();
  await card(0).waitFor();
  assert.deepEqual(await geometry(), reset);
});

it("undoes the whole settled map including floating positions and the warm cache", async t => {
  const {page, button, card, key} = await open(t,
    ["# West orchard","# East gate","- [ ] Meet on the ferry","[[West orchard]] pruning",
      "[[East gate]] tickets","[[West orchard]] plans","[[East gate]] museum","[[East gate]] timetable"],
    [[-540,-15],[560,0],[25,195]]);
  const world = () => page.locator(".glassnote").evaluateAll(nodes => nodes.map(n => n.style.transform));
  await page.waitForFunction(() => window.writes.at(-1)?.settledLayout);
  const original = await world();
  const saved = () => page.evaluate(() => {
    const {entries,settledLayout} = window.writes.at(-1);
    return [settledLayout,Object.values(entries).map(e => e.autoPosition)];
  });
  const checkpoint = await saved();
  for (const slider of [false, true]) {
    await page.evaluate(() => { window.writes = []; });
    if (slider) {
      await key("Meta+,");
      const distance = page.getByLabel("Pinned note distance");
      await distance.press("End");
      await page.getByText("Pins rearranged").waitFor();
      await distance.press("ArrowLeft");
      await key("Escape");
    } else await button("Auto place").click();
    await page.getByText("Pins rearranged").waitFor();
    await page.waitForFunction(original => window.writes.at(-1)?.settledLayout &&
      window.writes.at(-1).settledLayout !== original, checkpoint[0]);
    assert.notDeepEqual((await world()).slice(3),original.slice(3));
    await page.evaluate(() => { window.writes = []; });
    await button("Undo").click();
    // The previous slider step's cache write may still be in flight.
    await page.waitForFunction(original => window.writes.at(-1)?.settledLayout === original,checkpoint[0]);
    assert.deepEqual(await world(),original);
    assert.deepEqual(await saved(),checkpoint);
    await page.reload();
    await card(7).waitFor();
    assert.deepEqual(await world(),original);
  }
});

it("restores a manual camera when Escape interrupts a search preview returning to a card", async t => {
  const {page, key, card} = await open(t, ["# West orchard","# East gate"],[[-540,0],[560,0]],"no-preference");
  await page.mouse.move(50,135);
  await page.mouse.down();
  await page.mouse.move(368,157,{steps:3});
  await page.mouse.up();
  await page.mouse.move(425,280);
  await page.mouse.wheel(0,-450);
  const stored = () => page.evaluate(() => localStorage.getItem("lattice-camera:v1:"));
  const framing = () => page.locator(".space-content").evaluate(el => el.style.transform);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("lattice-camera:v1:"))?.camera.zoom > .6);
  await key("ArrowRight");
  assert.ok(await card(0).evaluate(el => el === document.activeElement));
  const before = [await stored(),await framing()];
  await key("Meta+k");
  await page.getByRole("combobox").fill("East gate");
  await card(1).and(page.locator(".search-focus")).waitFor();
  await page.waitForTimeout(650);
  await key("Backspace");
  await key("Escape");
  assert.ok(await card(0).evaluate(el => el === document.activeElement));
  await page.waitForTimeout(650);
  assert.deepEqual([await stored(),await framing()],before);
  await page.reload();
  await card(0).waitFor();
  assert.deepEqual([await stored(),await framing()],before);
});

it("commits pin distance with placement and never cancels for decorative toggles", async t => {
  const {page,key,button} = await open(t,["West","East","- [ ] Task","West plans"],
    [[-560,-15],[520,0],[35,230]], "no-preference");
  const positions = () => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("lattice-layout:")).notes).map(n => [n.x,n.y]));
  const original = await positions();
  const slider = page.getByLabel("Pinned note distance");
  await key("Meta+,");
  await slider.press("ArrowRight");
  await page.getByText("Pins rearranged").waitFor();
  const settled = await positions();
  assert.notDeepEqual(settled,original);
  for (const option of ["Tasks", "Grid"]) {
    await slider.press("End");
    await page.locator(".auto-place-button.active").waitFor();
    await key("Escape");
    await button("Workspace options").click();
    await page.getByRole("checkbox",{name:option,exact:true}).click();
    await key("Escape");
    await page.locator(".auto-place-button:enabled").waitFor();
    await key("Meta+,");
    if (option === "Tasks") {
      assert.deepEqual(await positions(),settled);
      assert.equal(await slider.inputValue(),"1.05");
      await key("Escape");
      await key("Meta+z");
      await page.waitForFunction(() => JSON.parse(localStorage.getItem("lattice-layout:")).notes["2026-12-01@0"].x === -560);
      assert.deepEqual(await positions(),original);
      await key("Meta+,");
      assert.equal(await slider.inputValue(),"1");
    } else {
      assert.notDeepEqual(await positions(),original);
      assert.equal(await slider.inputValue(),"2.5");
    }
  }
});

it("returns an archived note and its neighbors to their places even before reindex finishes", async t => {
  const {page,button,card,key} = await open(t,
    ["# West garden cherries","# East summer trip","# Quantum computing applications","Harbor lease agreement"],
    [[-980,0],[1030,0]]);
  await page.waitForFunction(() => window.writes.at(-1)?.settledLayout);
  const signature = await page.evaluate(() => window.writes.at(-1).settledLayout);
  const map = () => page.locator(".glassnote").evaluateAll(cards => cards.map(n => n.style.transform));
  const original = await map();
  await page.mouse.move(50,130);
  await page.mouse.down();
  await page.mouse.move(392,126,{steps:3});
  await page.mouse.up();
  await page.mouse.move(425,280);
  await page.mouse.wheel(0,-810);
  await page.waitForFunction(() => localStorage.getItem("lattice-camera:v1:"));
  for (const i of [2,0]) {
    await key("Meta+k");
    await page.getByRole("combobox").fill(i ? "Quantum computing applications" : "West garden cherries");
    await key("Enter");
    await button("Archive note").click();
    await card(i).waitFor({state:"hidden"});
    await page.waitForFunction(before => window.writes.at(-1)?.settledLayout &&
      window.writes.at(-1).settledLayout !== before, signature);
    await page.evaluate(() => { window.hold = true; });
    await button("Undo").click();
    await page.waitForFunction(() => window.waiting.length > 0);
    assert.deepEqual(await map(),original);
    await page.evaluate(() => window.resume());
    await page.waitForFunction(before => window.writes.at(-1)?.settledLayout === before, signature);
    assert.deepEqual(await map(),original);
    await page.reload();
    await card(i).waitFor();
    assert.deepEqual(await map(),original);
  }
});

it("cycles through every visible card even when none of its neighbors points to it", async t => {
  const {page, key, card} = await open(t, Array.from({length:6}, (_,i) => "Item " + (i + 1)),
    [[-390,0],[130,-130],[130,130],[390,-130],[390,130],[260,0]]);
  const active = () => page.evaluate(() => document.activeElement.dataset.noteId);
  await key("ArrowRight");
  const first = await active(), visited = new Set();
  for (let i = 0; i < 6; i++) {
    visited.add(await active());
    await key("]");
  }
  assert.equal(visited.size,6);
  assert.equal(await active(),first);
  await key("[");
  const previous = await active();
  assert.notEqual(previous, first);
  await key("]");
  assert.equal(await active(),first);
  for (let i = 0; i < 6 && await active() !== id(5); i++) await key("]");
  await page.locator(".card-peek").getByText("Item 6").waitFor();
  await key("Enter");
  await page.getByRole("article").getByText("Item 6").waitFor();
  await key("Escape");
  await page.locator(".card-peek").getByText("Item 6").waitFor();
  assert.equal(await active(),id(5));
  await key("p");
  assert.equal(await card(5).and(page.locator(".pinned")).count(),0);
});

for (const manual of [false,true]) it("zooms from the visible search target with prior manual view " + manual, async t => {
  const {page, key, card} = await open(t, ["West orchard","East gate"], [[-580,0],[580,0]]);
  if (manual) {
    const left = await center(card(0));
    await page.mouse.move(left.x, left.y);
    await page.mouse.wheel(0,-600);
    await page.waitForFunction(() => localStorage.getItem("lattice-camera:v1:"));
  }
  await key("Meta+f");
  await page.getByRole("combobox").fill('"East gate"');
  await card(1).and(page.locator(".search-focus")).waitFor();
  const at = await center(card(1));
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0,-80);
  await page.getByRole("combobox").waitFor({state:"hidden"});
  const after = await center(card(1));
  assert.ok(Math.hypot(after.x-at.x, after.y-at.y) < 2);
});

for (const motion of ["reduce","no-preference"]) it("offers to show a distant new note without moving the current view, " + motion, async t => {
  const {page, key, save, button, card} = await open(t, ["# West orchard","# East gate"], [[-540,0],[540,0]], motion);
  await key("ArrowLeft");
  await key("ArrowLeft");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.noteId),id(0));
  for (let i=0; i<6; i++) await key("Meta+=");
  const camera = () => page.locator(".space-content").evaluate(el => el.style.transform);
  const before = await camera();
  await key("Meta+n");
  await save("East photo walk [[East gate]]");
  const action = button("Show");
  await action.waitFor();
  assert.equal(await camera(), before);
  const photo = page.locator(".glassnote").filter({hasText:"East photo walk"});
  assert.ok((await center(photo)).x > 850);
  await action.click();
  await action.waitFor({state:"hidden"});
  assert.ok(Math.abs((await center(photo)).x - 425) < 1);
  assert.ok(await photo.evaluate(el => document.activeElement === el));
  await key("Enter");
  await page.getByRole("article").getByText("East photo walk", {exact:false}).first().waitFor();
  await key("Escape");
  await key("Meta+0");
  await card(0).waitFor();
  await key("Meta+n");
  await save("West notes");
  await page.locator(".glassnote").filter({hasText:"West notes"}).waitFor();
  assert.equal(await action.count(),0);
});

it("keeps subpixel labels accessible and restores full text at the same coordinates after zoom", async t => {
  const {page, card, key} = await open(t, ["West book", "Middle task\nSecond line", "East book"],
    [[-4900,0], [0,0], [4900,0]]);
  const centerCard = card(1);
  const dimensions = () => centerCard.evaluate(el => [el.offsetWidth, el.offsetHeight, el.style.transform]);
  const before = await dimensions();
  await page.locator(".space-content.miniature").waitFor();
  assert.equal(await centerCard.locator(".cardtext").isVisible(), false);
  assert.equal(await centerCard.locator(".pin-dot").isVisible(), true);
  await page.getByRole("button", {name:/Pinned.*Middle task/}).waitFor();
  await key("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.noteId), id(1));
  await page.locator(".card-peek").getByText("Middle task", {exact:false}).waitFor();
  for (let i=0;i<5;i++) await key("Meta+=");
  await centerCard.locator(".cardtext").waitFor();
  assert.deepEqual(await dimensions(), before);
  await key("Meta+0");
  await page.locator(".space-content.miniature").waitFor();
  assert.deepEqual(await dimensions(), before);
  await key("Enter");
  await page.getByRole("article").getByText("Middle task", {exact:false}).waitFor();
});

it("opens a miniature pin on a center tap and still lets Option-click unpin it", async t => {
  const { page, card } = await open(t, ["Topic 26","Topic 19","Topic 12"],
    [[-3294,869],[0,0],[3294,-869]]);
  const first = card(0);
  const pinned = () => page.evaluate(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].pinned, id(0));
  await page.locator(".space-content.miniature").waitFor();
  const { x, y } = await center(first);
  await page.mouse.move(Math.round(x), Math.round(y));
  await page.locator(".card-peek").getByText("Topic 26").waitFor();
  await page.mouse.click(Math.round(x), Math.round(y));
  await page.getByRole("article").getByText("Topic 26").waitFor({ timeout: 1200 });
  assert.equal(await pinned(), true);
  await page.keyboard.press("Escape");
  await first.click({ modifiers: ["Alt"] });
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("lattice-layout:")).notes[id].pinned === false, id(0));
  assert.equal(await page.getByRole("article").count(), 0);
});
