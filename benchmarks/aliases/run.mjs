import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, preview } from "vite";
import { chromium } from "playwright";
import { modelAssets, sha256 } from "../../scripts/model-assets.mjs";

const root = "benchmarks/aliases/";
for (const line of readFileSync(root + "SHA256SUMS", "utf8").trim().split("\n")) {
  const [hash, file] = line.split("  ");
  assert.equal(sha256(root + file), hash, file);
}
const outDir = mkdtempSync(join(tmpdir(), "lattice-aliases-"));
let browser, server;
try {
  await build({ configLoader: "native", logLevel: "error", build: {
    outDir, rolldownOptions: { input: root + "measure.mjs", output: { entryFileNames: "trial.js" } },
  } });
  const { fingerprint, unexpected } = modelAssets(outDir);
  assert.deepEqual(unexpected, []);
  server = await preview({ configFile: false, logLevel: "error", build: { outDir }, preview: { host: "127.0.0.1", port: 0 } });
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors = [], assets = new Set();
  page.on("pageerror", e => errors.push(e.message));
  await page.context().route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push(url.origin);
      return route.abort();
    }
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<script type="module" src="/trial.js"></script>' });
    assets.add(url.pathname);
    return route.continue();
  });
  await page.goto(origin);
  const results = await page.evaluate(() => window.measure());
  assert.deepEqual(errors, []);
  assert.ok([...assets].some(x => x.endsWith("model_quantized.onnx")));
  assert.ok([...assets].some(x => x.endsWith(".wasm")));
  console.log(JSON.stringify({ fingerprint, browser: browser.version(), results }, null, 2));
} finally {
  await browser?.close();
  await server?.close();
  rmSync(outDir, { recursive: true, force: true });
}
