// Production, disposable origin. Check both the rendered map and its durable
// layout/cache after moving the pins around a zoomed-in floating card.
import assert from "node:assert/strict";
import { isDeepStrictEqual as equal } from "node:util";
import { chromium } from "playwright";
import { preview } from "vite";

const outDir = process.argv[2] ?? "dist";
const server = await preview({ configFile:false, logLevel:"error", build:{outDir}, preview:{host:"127.0.0.1",port:0} });
const origin = new URL(server.resolvedUrls.local[0]).origin;
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const day = "2026-12-01";
const id = i => day + "@" + (i + 1);
const titles = [
  "# West orchard", "# East gate", "- [ ] Meet on the ferry", "[[West orchard]] pruning",
  "[[East gate]] tickets", "[[West orchard]] plans", "[[East gate]] museum visit",
  "[[West orchard]] cider", "[[East gate]] bus timetable", "[[East gate]] exact stop",
  "[[West orchard]] lunch", "Publishing trades", "Views on music",
];
const pins = [[-540,-15],[560,0],[25,195]];
const notes = Object.fromEntries(titles.map((_, i) => [id(i), {
  id:id(i), date:day, captureOrder:i+1, createdAt:1, updatedAt:1, legacyLineHash:"cbf29ce484222325",
  pinned:!!pins[i], ...(pins[i] && {x:pins[i][0], y:pins[i][1]}),
}]));
const seed = {
  "lattice-days":JSON.stringify(Object.fromEntries(titles.map((title,i) => [id(i),title]))),
  "lattice-layout:":JSON.stringify({version:1,nextCaptureOrder:titles.length+1,notes}),
  "lattice-stars":"false",
};

async function snapshot(page) {
  return page.evaluate(async () => {
    const read = req => new Promise((ok, fail) => {
      req.onsuccess = () => ok(req.result);
      req.onerror = () => fail(req.error);
    });
    const db = await read(indexedDB.open("lattice-cache"));
    const [raw] = await read(db.transaction("semantic-cache").objectStore("semantic-cache").getAll());
    db.close();
    const cache = JSON.parse(raw);
    const fixed = {}, floating = {};
    for (const n of Object.values(JSON.parse(localStorage.getItem("lattice-layout:")).notes)) {
      if (n.pinned) fixed[n.id] = [n.x,n.y];
      else {
        const {x,y} = cache.entries[n.id].autoPosition;
        floating[n.id] = [x,y];
      }
    }
    const rendered = Array.from(document.querySelectorAll(".glassnote")).every(el => {
      const [wx,wy] = el.style.transform.match(/-?[\d.]+/g).map(Number);
      const [x,y] = fixed[el.dataset.noteId] ?? floating[el.dataset.noteId];
      return Math.hypot((wx-425)/2-x, (280-wy)/2-y) < .001;
    });
    const settings = key => JSON.parse(localStorage.getItem(key));
    return {fixed, floating, rendered, engine:cache.modelRevision, signature:cache.settledLayout,
      camera:document.querySelector(".space-content").style.transform,
      bookmark:settings("lattice-camera:v1:"), spacing:settings("lattice-physics-settings:dir:") ??
        settings("lattice-physics-settings") ?? {nodeDistance:1,kingDistance:1},
      blank:Array.from(document.querySelectorAll("button")).some(el => el.textContent.includes("Bring notes into view"))};
  });
}

function compare(before, after) {
  const distances = Object.entries(before.floating).map(([id,[x,y]]) =>
    Math.hypot(x - after.floating[id][0],y - after.floating[id][1]));
  const changed = distances.filter(Boolean).length;
  return { changed, maxDrift:+Math.max(...distances).toFixed(3), blank:after.blank,
    sameCamera:before.camera===after.camera, exact:!changed && after.rendered && !after.blank && equal(before,after) };
}

async function run(mode, fallback, reducedMotion) {
  const values = mode === "reset"
    ? {...seed,"lattice-physics-settings":JSON.stringify({kingDistance:1.25,nodeDistance:1.4})} : seed;
  const page = await browser.newPage({viewport:{width:850,height:560},reducedMotion,serviceWorkers:"block",
    storageState:{cookies:[],origins:[{origin,localStorage:Object.entries(values).map(([name,value]) => ({name,value}))}]}});
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.context().route("**/*", route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  const key = k => page.keyboard.press(k);
  const button = name => page.getByRole("button",{name,exact:true});
  const ready = async () => {
    await page.locator(".glassnote").first().waitFor();
    await page.locator(".auto-place-button:enabled").waitFor();
    await page.waitForTimeout(220);
  };
  const settled = async () => {
    await page.getByText("Pins rearranged").waitFor();
    await ready();
  };
  try {
    if (fallback) await page.addInitScript(() => { window.Worker = undefined; });
    await page.goto(origin);
    await ready();
    if (mode === "filtered") {
      await button("Workspace options").click();
      await page.getByRole("checkbox",{name:"Tasks",exact:true}).uncheck();
      await key("Escape");
    }
    const r = await page.locator('[data-note-id="'+id(8)+'"]').boundingBox();
    await page.mouse.move(10,92);
    await page.mouse.down();
    await page.mouse.move(10+425-r.x-r.width/2,92+280-r.y-r.height/2,{steps:3});
    await page.mouse.up();
    await page.waitForTimeout(60);
    await page.mouse.move(425,280);
    await page.mouse.wheel(0,-1550);
    await page.waitForFunction(anchor => JSON.parse(localStorage.getItem("lattice-camera:v1:"))?.anchor === anchor,id(8));
    await page.waitForTimeout(260);
    const before = await snapshot(page);
    assert(before.rendered && !before.blank && before.signature);
    assert.equal(Object.keys(before.floating).length,10);
    assert.equal(Object.keys(before.fixed).length,3);
    assert(before.engine.includes(fallback ? "local-hybrid" : "MiniLM"));
    if (mode === "auto" || mode === "filtered") await button("Auto place").click();
    else {
      await key("Meta+,");
      const slider = page.getByLabel("Pinned note distance");
      if (mode === "reset") await button("Reset").click();
      else await slider.press("End");
      if (mode === "coalesce") { await settled(); await slider.press("ArrowLeft"); }
    }
    if (mode === "cancel") {
      if (reducedMotion !== "reduce") await page.locator(".auto-place-button.active").waitFor();
      await key("Meta+z");
    } else {
      await settled();
      assert(!equal(before.fixed,(await snapshot(page)).fixed));
      await button("Undo").click();
    }
    await page.locator(".savefeedback").filter({hasText:/restored/}).waitFor();
    if (await page.locator(".settings-panel").count()) await key("Escape");
    await page.waitForTimeout(reducedMotion === "reduce" ? 300 : 800);
    const undo = compare(before,await snapshot(page));
    await page.reload();
    await ready();
    await page.waitForTimeout(200);
    const restart = compare(before,await snapshot(page));
    assert.deepEqual(errors,[]);
    return {mode,engine:before.engine,motion:reducedMotion,undo,restart};
  } finally { await page.context().close(); }
}

const results = [];
try {
  for (const motion of ["reduce","no-preference"]) for (const fallback of [true,false]) {
    for (const mode of ["auto","slider","coalesce","reset","filtered","cancel"]) {
      const row = await run(mode,fallback,motion);
      results.push(row);
      console.error(row.engine,motion,mode,row.undo.maxDrift,row.restart.maxDrift);
    }
  }
  console.log(JSON.stringify({browser:browser.version(),results},null,2));
} finally { await browser.close(); await server.close(); }
