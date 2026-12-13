// node benchmarks/performance/first-capture.mjs dist 5
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";

const [outDir = "dist", repetitions = "5"] = process.argv.slice(2);
const server = await preview({
  configFile: false, logLevel: "error", build: { outDir },
  preview: { host: "127.0.0.1", port: 0 },
});
const origin = new URL(server.resolvedUrls.local[0]).origin;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const samples = [];
try {
  for (let i = 0; i < Number(repetitions); i++) {
    const page = await browser.newPage({
      viewport: { width: 850, height: 560 }, reducedMotion: "reduce", serviceWorkers: "block",
    });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    await page.goto(origin);
    await page.locator(".capture:enabled").waitFor();
    await page.keyboard.press("Enter");
    await page.locator("textarea").fill("# A first idea\nDraft a probability proof.");
    await page.evaluate(() => {
      document.addEventListener("keydown", event => {
        if (event.key === "Enter" && event.shiftKey) window.triggered = performance.now();
      }, true);
      const check = () => {
        if (document.querySelector(".glassnote")?.offsetWidth) window.visible = performance.now();
        else requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
    await page.keyboard.press("Shift+Enter");
    await page.waitForFunction(() => window.visible);
    samples.push(await page.evaluate(() => +(window.visible - window.triggered).toFixed(1)));
    await page.waitForFunction(() => !document.querySelector(".savefeedback"));
    await page.locator('[aria-label="Workspace options"]').click();
    assert.match(await page.locator(".engine-meta").innerText(), /MiniLM/);
    await page.context().close();
  }
  assert(samples.every(n => n > 0));
  console.log(JSON.stringify({ chromium: browser.version(), firstCardMs: samples }));
} finally {
  await browser.close();
  await server.close();
}
