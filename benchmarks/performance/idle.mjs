// node benchmarks/performance/idle.mjs dist 3
// Count decorative canvas work and renderer tasks. No power inference.
import assert from "node:assert/strict";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";

const [directory = "dist", runs = "3"] = process.argv.slice(2);
const n = Number(runs);
assert(Number.isSafeInteger(n) && n > 0 && n % 2 === 1);
const server = await preview({
  configFile: false, logLevel: "error", build: { outDir: resolve(directory) },
  preview: { host: "127.0.0.1", port: 0 },
});
const url = server.resolvedUrls.local[0];
const samples = [];
const options = {
  viewport: { width: 1240, height: 800 }, deviceScaleFactor: 2,
  reducedMotion: "no-preference", serviceWorkers: "block",
};
const sampleMs = 1500;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const round = x => Math.round(x * 10) / 10;
try {
  for (let i = 0; i < n; i++) {
    const page = await browser.newPage(options);
    await page.route("**/*", route => route.request().url().startsWith(url) ? route.continue() : route.abort());
    await page.addInitScript(() => {
      localStorage.setItem("lattice-days", JSON.stringify({"2026-12-01@1":"Draft a paper outline"}));
      window.Worker = undefined;
      window.paints = 0;
      const clear = CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect = function (...args) {
        if (this.canvas.parentElement?.classList.contains("space-map")) window.paints++;
        return clear.apply(this, args);
      };
    });
    const session = await page.context().newCDPSession(page);
    await session.send("Performance.enable");
    await page.goto(url);
    await page.locator(".glassnote").waitFor();
    assert(await page.evaluate(() => document.hasFocus() && !document.hidden));
    async function snapshot() {
      const paints = await page.evaluate(() => window.paints);
      const m = await session.send("Performance.getMetrics");
      return { paints, ...Object.fromEntries(m.metrics.map(v => [v.name, v.value])) };
    }
    async function sample() {
      await page.waitForTimeout(250);
      const start = await snapshot();
      await page.waitForTimeout(sampleMs);
      const end = await snapshot();
      const sec = end.Timestamp - start.Timestamp;
      return {
        paintsPerSec: round((end.paints - start.paints) / sec),
        taskMsPerSec: round((end.TaskDuration - start.TaskDuration) * 1000 / sec),
      };
    }
    const map = await sample();
    assert(map.paintsPerSec > 0);
    await page.keyboard.press("Meta+n");
    await page.locator(".paper-source").waitFor();
    const editor = await sample();
    await page.keyboard.press("Escape");
    await page.locator(".paper-backdrop").waitFor({state:"hidden"});
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    const syntheticBlur = await sample();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const resumed = await sample();
    assert(resumed.paintsPerSec > 0);
    await page.emulateMedia({reducedMotion:"reduce"});
    const reduce = await sample();
    assert.equal(reduce.paintsPerSec, 0);
    samples.push({map, editor, syntheticBlur, resumed, reduce});
    await page.context().close();
  }
  const med = a => a.sort((x,y)=>x-y)[Math.floor(n/2)];
  const medians = Object.fromEntries(Object.keys(samples[0]).map(k => [k, {
    paintsPerSec: med(samples.map(s=>s[k].paintsPerSec)),
    taskMsPerSec: med(samples.map(s=>s[k].taskMsPerSec)),
  }]));
  console.log(JSON.stringify({
    cpu: cpus()[0].model, chromium: browser.version(), options, sampleMs, medians, samples,
  }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
