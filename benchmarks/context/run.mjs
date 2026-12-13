// Run from a source checkout with the local weights and dependencies installed.
// Build a temporary entry point with the project's normal production settings.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { build, preview } from "vite";

const split = process.argv[2];
assert(["dev","validation"].includes(split));
const file = new URL("./" + split + ".mjs", import.meta.url);
const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
const { book, strong, adjacent, redundant, authored } = await import(file.href);
const labels = new Map();
const key = (a, b) => [a,b].sort().join(" ");
for (const [grade, list] of Object.entries({strong, adjacent, redundant, authored})) {
  for (const pair of list) {
    const [a, b, extra] = pair.split(" ");
    assert(a !== b && book[a] && book[b] && !extra && !labels.has(key(a,b)), "Invalid judgment " + pair);
    labels.set(key(a,b), grade);
  }
}
const names = Object.keys(book);
const id = i => "2026-11-" + String(2 + Math.floor(i * 3 / 8)).padStart(2,"0") + "@" + (0x101+i).toString(16);
const byId = Object.fromEntries(names.map((name,i) => [id(i), name]));
const files = Object.fromEntries(names.map((name,i) => [id(i), book[name]]));

function assess(edges) {
  const annotated = edges.map(({source,target,evidence,similarity,rawCosine}) => {
    const pair = key(byId[source], byId[target]);
    return { pair, grade: labels.get(pair) ?? "distracting", reason: evidence.kind,
      score: similarity, cosine: rawCosine, source, target };
  });
  const explicit = annotated.filter(e=>e.reason === "wikilink");
  const inferred = annotated.filter(e=>e.reason !== "wikilink");
  const useful = e => e.grade === "strong" || e.grade === "adjacent";
  function counts(rows) {
    return { total: rows.length, useful: rows.filter(useful).length,
      redundant: rows.filter(e=>e.grade === "redundant").length,
      distracting: rows.filter(e=>e.grade === "distracting").length };
  }
  function neighbors(k) {
    const groups = Object.keys(files).map(id => inferred.filter(e => e.source === id || e.target === id)
      .map(e => ({...e, other: id === e.source ? e.target : e.source}))
      .sort((a,b) => b.score - a.score || b.cosine - a.cosine || a.other.localeCompare(b.other))
      .slice(0,k)).filter(g=>g.length);
    return { ...counts(groups.flat()), readers: groups.length,
      onlyUnhelpful: groups.filter(g=>!g.some(useful)).length,
      onlyHelpful: groups.filter(g=>g.every(useful)).length };
  }
  return {
    explicit: explicit.filter(e=>e.grade === "authored").length,
    unjudgedLinks: explicit.filter(e=>e.grade !== "authored").map(e=>e.pair),
    inferred: counts(inferred),
    references: counts(inferred.filter(e=>e.reason === "shared-reference")),
    top1: neighbors(1), top3: neighbors(3),
    pairs: annotated.map(e=>[e.pair, e.grade, e.reason, e.score]),
  };
}
const outDir = mkdtempSync(join(tmpdir(), "lattice-context-"));
let server, browser;
try {
  await build({ logLevel:"error", build:{ outDir },
    plugins:[{name:"graph-entry", enforce:"pre", transform(_, name) {
      if (name !== resolve("src/main.tsx")) return;
      return `
      import { parse } from "./storage.ts";
      import { emptyLayout, ensureCaptureOrders } from "./layoutStore.ts";
      import { LatticeSemanticEngine } from "./engine/semanticEngine.ts";
      window.score = async (files, modelId) => {
        const notes = parse(files);
        const { layout } = ensureCaptureOrders(notes, emptyLayout());
        const engine = new LatticeSemanticEngine({ deferLayout:true, modelId });
        const { edges, modelRevision } = await engine.processNotes(notes, layout);
        const cache = Object.values(engine.exportCache().entries);
        return { edges, modelRevision, count:cache.filter(row=>row.vector.length===384).length };
      };`;
    }}],
  });
  server = await preview({configFile:false, build:{outDir}, logLevel:"error", preview:{host:"127.0.0.1",port:0}});
  const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const results = {};
  for (const model of ["Xenova/all-MiniLM-L6-v2", "local-hybrid-v2"]) {
    const page = await browser.newPage({serviceWorkers:"block"});
    const errors = [];
    page.on("pageerror", error=>errors.push(error.message));
    await page.route("**/*", route=>{
      if (route.request().url().startsWith(url)) return route.continue();
      errors.push("Nonlocal request");
      return route.abort();
    });
    await page.goto(url);
    await page.waitForFunction(()=>typeof window.score === "function");
    const data = await page.evaluate(([f,m])=>window.score(f,m),[files,model]);
    assert.equal(data.modelRevision,model);
    assert.equal(data.count,names.length);
    assert.deepEqual(errors,[]);
    results[model] = assess(data.edges);
    await page.context().close();
  }
  console.log(JSON.stringify({split, hash, chromium:browser.version(), size:names.length,
    judgments: {strong:strong.length, adjacent:adjacent.length, redundant:redundant.length, authored:authored.length},
    results},null,2));
} finally {
  await browser?.close();
  await server?.close();
  rmSync(outDir, {recursive:true, force:true});
}
