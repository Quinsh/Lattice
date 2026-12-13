import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { it } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";
import { defaultModel, modelAssets } from "../../scripts/model-assets.mjs";

it("takes model assets from the current bundle even when a previous worker cached its own copy", async t => {
  const server = await preview({ configFile: false, logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  const script = readdirSync("dist/assets").find(name => /^embeddingWorker-.*\.js$/.test(name));
  assert.ok(script);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  const outside = [], requested = new Set();
  let available = true;
  await page.context().route("**/*", route => {
    const { origin: target, pathname } = new URL(route.request().url());
    if (target !== origin) {
      outside.push(target);
      return route.abort();
    }
    if (pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    if (pathname.startsWith("/models/")) {
      requested.add(pathname);
      if (!available) return route.fulfill({ status: 404, body: "Missing" });
    }
    return route.continue();
  });
  await page.goto(origin);
  const path = "/models/" + defaultModel + "/";
  const neural = !modelAssets("dist").unexpected.length;
  await page.evaluate(async ({ path, neural }) => {
    const cache = await caches.open("transformers-cache");
    if (neural) {
      await cache.addAll(["config.json", "tokenizer_config.json", "tokenizer.json", "onnx/model_quantized.onnx"]
        .map(name => path + name));
    } else {
      await cache.put(path + "config.json", new Response("{}"));
    }
  }, { path, neural });
  const start = () => page.evaluate(file => new Promise((resolve, reject) => {
    const worker = new Worker("/assets/" + file, { type: "module" });
    const timer = setTimeout(() => reject(Error("Initialization timed out")), 15000);
    worker.onmessage = ({ data }) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(data.type);
    };
    worker.onerror = () => reject(Error("Worker error"));
    worker.postMessage({ type: "init" });
  }), script);
  requested.clear();
  available = false;
  assert.equal(await start(), "unavailable");
  assert.ok(requested.has(path + "config.json"));
  if (neural) {
    requested.clear();
    available = true;
    assert.equal(await start(), "ready");
    assert.ok(requested.has(path + "onnx/model_quantized.onnx"));
  }
  assert.deepEqual(outside, []);
});
