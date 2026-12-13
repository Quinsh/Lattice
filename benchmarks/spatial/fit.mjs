// Start each production build on a loopback port, then pass the ports in order.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { graphPrompts } from "../performance/fixtures.mjs";

const files = Object.fromEntries(graphPrompts.map((text, i) => ["2026-12-01@" + (i+1), text]));
const ports = process.argv.slice(2).map(Number);
assert(ports.length && ports.every(p => Number.isInteger(p) && p > 0 && p <= 65535));
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
const viewport = {width:1240,height:800};
const results = [];
try {
  for (const port of ports) {
    const origin = "http://127.0.0.1:" + port;
    const page = await browser.newPage({viewport, reducedMotion:"reduce", serviceWorkers:"block",
      storageState:{cookies:[],origins:[{origin,localStorage:[{name:"lattice-days",value:JSON.stringify(files)}]}]}});
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      errors.push("Off-origin request");
      return route.abort();
    });
    await page.goto(origin);
    await page.waitForFunction(n => document.querySelectorAll(".glassnote").length === n, graphPrompts.length);
    await page.evaluate(() => document.fonts.ready);
    const bounds = () => page.evaluate(() => {
      const cards = [...document.querySelectorAll(".glassnote")].map(el => el.getBoundingClientRect());
      const zoom = new DOMMatrix(getComputedStyle(document.querySelector(".space-content")).transform).a;
      return {zoom, left:Math.min(...cards.map(r=>r.left)), right:Math.max(...cards.map(r=>r.right)),
        top:Math.min(...cards.map(r=>r.top)), bottom:Math.max(...cards.map(r=>r.bottom))};
    });
    await page.waitForTimeout(900);
    const settled = await bounds();
    await page.waitForTimeout(500);
    assert.deepEqual(await bounds(), settled, "Map has not settled");
    assert.deepEqual(errors, []);
    results.push(settled);
    await page.close();
  }
  console.log(JSON.stringify({chromium:browser.version(),viewport,cards:graphPrompts.length,results},null,2));
} finally { await browser.close(); }
