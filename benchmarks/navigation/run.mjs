// Measure the actual selected search results in the production UI. Compare two
// fixed builds of the same browser app without writing to any existing profile.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";

const [outDir = "dist", split = "dev"] = process.argv.slice(2);
const partial = ["prefix-dev", "prefix-test"].includes(split);
assert(partial || ["dev","validation"].includes(split));
const folder = partial ? "prefixes/" : "";
const bytes = await readFile(new URL(folder + split + ".json", import.meta.url));
if (partial) {
  const manifest = await readFile(new URL("prefixes/splits.sha", import.meta.url), "utf8");
  const hash = createHash("sha256").update(bytes).digest("hex");
  assert(manifest.split("\n").includes(hash + "  " + split + ".json"));
}
const {notes, queries} = JSON.parse(bytes);
const names = Object.keys(notes);
const id = i => "2026-12-01@" + String(i + 1);
const ids = new Map(names.map((key, i) => [id(i), key]));
const data = Object.fromEntries(names.map((key, i) => [id(i), notes[key]]));
assert(queries.every(q => q.text.trim() && ["other","title","ambiguous"].includes(q.kind) &&
  q.targets.length && q.targets.every(k => names.includes(k))));
assert.equal(new Set(queries.map(q => q.text)).size, queries.length);
const server = await preview({configFile:false, logLevel:"error", build:{outDir}, preview:{host:"127.0.0.1",port:0}});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const origin = new URL(server.resolvedUrls.local[0]).origin;
const summary = { split, hash:createHash("sha256").update(bytes).digest("hex"),
  browser:browser.version(), notes:names.length, queries:queries.length };
try {
  for (const mode of ["neural","fallback"]) {
    const page = await browser.newPage({
      storageState:{ cookies:[], origins:[{origin,localStorage:[{ name:"lattice-days",value:JSON.stringify(data) }]}] },
      viewport:{width:1240,height:800}, serviceWorkers:"block", reducedMotion:"reduce",
    });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.context().route("**/*", route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      errors.push("External request");
      return route.abort();
    });
    if (mode === "fallback") await page.addInitScript(() => { window.Worker = undefined; });
    await page.goto(origin);
    await page.locator(".glassnote").first().waitFor();
    await page.getByRole("button",{name:"Workspace options"}).click();
    const status = await page.locator(".engine-meta").textContent();
    assert(status.includes(mode === "neural" ? "MiniLM" : "local-hybrid-v2"), status);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Meta+f");
    const input = page.getByRole("combobox");
    const outcomes = [];
    for (const {text, targets, kind} of queries) {
      await input.fill(text);
      await page.locator('[role="option"][aria-selected="true"]').waitFor();
      assert.equal(await page.locator(".search-heading span").last().textContent(),"Relevance");
      const selected = [];
      for (let i=0; i<5; i++) {
        if (i) await page.keyboard.press("ArrowDown");
        await page.waitForFunction(({i,previous}) => {
          const hit = document.querySelector(".glassnote.search-focus");
          return document.querySelector("#match-"+i)?.getAttribute("aria-selected") === "true" &&
            hit?.dataset.noteId && hit.dataset.noteId !== previous;
        }, {i, previous:selected.at(-1)}, {timeout:3000});
        selected.push(await page.locator(".glassnote.search-focus").getAttribute("data-note-id"));
      }
      assert.equal(new Set(selected).size,5);
      const hit = selected.findIndex(doc => targets.includes(ids.get(doc)));
      outcomes.push({kind, rank: hit < 0 ? 0 : hit+1});
      if (partial) {
        (summary[mode + "Ranks"] ??= []).push(hit < 0 ? 0 : hit + 1);
        if (split === "prefix-dev") console.error(mode, text, hit + 1, selected.map(id => ids.get(id)));
      }
    }
    const report = {};
    for (const kind of ["title","ambiguous","other","all"]) {
      const rows = outcomes.filter(row => kind === "all" || row.kind === kind);
      assert(rows.length);
      report[kind] = { n:rows.length, top1:rows.filter(r => r.rank === 1).length,
        top5:rows.filter(r => r.rank).length,
        mrr5:+(rows.reduce((s,r) => s+(r.rank ? 1/r.rank : 0),0)/rows.length).toFixed(5) };
    }
    assert.deepEqual(errors,[]);
    summary[mode] = report;
    await page.context().close();
  }
  console.log(JSON.stringify(summary,null,2));
} finally {
  await browser.close();
  await server.close();
}
