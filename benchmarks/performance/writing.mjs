// node benchmarks/performance/writing.mjs /path/to/previous/dist dist 3
// Compare editor event processing on two local production builds. This
// measures keydown capture to input bubbling, not time to display pixels.
import assert from "node:assert/strict";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";

const [before, after = "dist", n = "3"] = process.argv.slice(2);
const runs = Number(n);
assert(before && Number.isSafeInteger(runs) && runs > 0 && runs % 2);
const list = count => Array.from({length:count}, (_,i)=>"- [ ] Read near Arbor ⺠ "+(i+1)).join("\n");
const documents = {
  shortList: list(1000), longList: list(4000),
  prose: Array.from({length:2000}, (_,i)=>"At 7 p.m. the grain wagon arrived from 京都. "+(i+1)).join("\n\n"),
};
const count = 1000, viewport = {width:850,height:560};
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const servers = {};
const median = a => {
  a.sort((a,b)=>a-b);
  return Math.round((a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])*5)/10;
};

async function typeInNote(url, body) {
  const page = await browser.newPage({viewport,reducedMotion:"reduce",serviceWorkers:"block"});
  const errors = [];
  page.on("pageerror", err=>errors.push(err.message));
  await page.route("**/*", r=>{
    if (r.request().url().startsWith(url)) return r.continue();
    errors.push("Nonlocal request");
    return r.abort();
  });
  await page.addInitScript(({body,count})=>{
    window.Worker = undefined;
    const files = {}, notes = {};
    for (let i=0; i<count; i++) {
      const id = "2026-12-01@" + (i+1).toString(16);
      files[id] = !i ? body : "# Atlas " + i + "\n\nDeparture " + i + " from Kyoto station";
      notes[id] = {id,date:"2026-12-01",pinned:true,x:i%36*222,y:Math.floor(i/36)*136,
        captureOrder:i+1,createdAt:1,updatedAt:1};
    }
    localStorage.setItem("lattice-days", JSON.stringify(files));
    localStorage.setItem("lattice-stars","false");
    localStorage.setItem("lattice-layout:", JSON.stringify({version:1,nextCaptureOrder:count+1,notes}));
    window.timings = [];
    let start;
    // Continuing a checkbox list can issue a line break and text input in
    // one command. Measure the last input belonging to each key.
    addEventListener("keydown",()=>{
      start = performance.now();
      window.timings.push(-1);
    },true);
    addEventListener("input",()=>{window.timings[window.timings.length-1]=performance.now()-start;});
  },{body,count});
  await page.goto(url);
  const first = page.locator('[data-note-id="2026-12-01@1"]');
  await first.waitFor();
  await page.locator('.space-map[aria-busy="false"]').waitFor();
  await page.locator('.savefeedback').waitFor({state:"hidden"});
  await first.evaluate(el=>el.click());
  await page.locator(".paper-text").waitFor();
  await page.keyboard.press("Meta+e");
  const field = page.locator(".paper-source");
  await field.evaluate(el=>{
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollTop=el.scrollHeight;
  });
  async function input(keys) {
    await page.evaluate(()=>window.timings=[]);
    for (const k of keys) {
      await page.keyboard.press(k);
      await page.waitForTimeout(32);
    }
    const ms = await page.evaluate(()=>window.timings);
    assert.equal(ms.length,keys.length);
    assert(ms.every(t=>t>=0));
    return ms;
  }
  const writing = await input("abcdefghis");
  const [enter] = await input(["Enter"]);
  const items = body.startsWith("- [ ]");
  assert.equal(await field.inputValue(), body + "abcdefghis\n" + (items ? "- [ ] " : ""));
  const [, opening, ...query] = await input("[[atlas");
  await page.getByRole("listbox",{name:"Link to a note"}).waitFor();
  assert(await field.evaluate(el=>{
    const drafts = Object.keys(localStorage).filter(k=>k.startsWith("lattice-draft:"));
    return drafts.length === 1 && JSON.parse(localStorage.getItem(drafts[0])).text === el.value;
  }));
  assert.deepEqual(errors,[]);
  await page.context().close();
  return {typing:median(writing),enter,opening,query:median(query)};
}
try {
  for (const [variant,dir] of Object.entries({before,after})) {
    servers[variant] = await preview({configFile:false,logLevel:"error",
      build:{outDir:resolve(dir)},preview:{host:"127.0.0.1",port:0}});
  }
  const results = {};
  for (const [label, body] of Object.entries(documents)) {
    const samples = {before:[], after:[]};
    for (let i=0; i<runs; i++) for (const k of i%2 ? ["after","before"] : ["before","after"]) {
      const t = await typeInNote(servers[k].resolvedUrls.local[0], body);
      samples[k].push({...t,enter:+t.enter.toFixed(1),opening:+t.opening.toFixed(1)});
    }
    const medians = Object.fromEntries(Object.entries(samples).map(([key,rows])=>[key,
      Object.fromEntries(Object.keys(rows[0]).map(col=>[col,median(rows.map(r=>r[col]))]))]));
    results[label] = {chars:body.length,medians,samples};
  }
  console.log(JSON.stringify({cpu:cpus()[0].model,chromium:browser.version(),count,viewport,results},null,2));
} finally {
  await browser.close();
  for (const server of Object.values(servers)) await server.close();
}
