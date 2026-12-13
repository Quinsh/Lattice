// Run from anywhere. The browser uses a temporary profile and exclusively loopback assets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rm, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build, preview } from "vite";
import { graphMetrics, retrievalMetrics, validate } from "./metrics.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const { values: options } = parseArgs({
  options: {
    source: { type: "string", default: join(here, "../..") },
    split: { type: "string", default: "dev" },
    models: { type: "string", default: "both" },
    repeats: { type: "string", default: "1" },
    details: { type: "boolean" },
  },
});
assert.ok(["dev", "held-out"].includes(options.split));
assert.ok(["neural", "fallback", "both"].includes(options.models));
assert.ok(!options.details || options.split === "dev", "Only inspect failures on development data");
const repeats = Number(options.repeats);
assert.ok(Number.isInteger(repeats) && repeats > 0);
const source = resolve(options.source);
const dataset = await import(`./${options.split}.mjs`);
validate(dataset);
const hash = async (file) => createHash("sha256").update(await readFile(file)).digest("hex");
const docKeys = Object.keys(dataset.notes);
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const dir = await mkdtemp(join(tmpdir(), "lattice-semantic-"));
const models = {
  fallback: "local-hybrid-v1",
  neural: "Xenova/all-MiniLM-L6-v2",
};
const quantile = (times, p) => [...times].sort((a, b) => a - b)[Math.ceil(times.length * p) - 1];

let browser, server;
try {
  await build({
    configFile: false,
    publicDir: false,
    logLevel: "error",
    resolve: { alias: { $src: join(source, "src") } },
    build: {
      outDir: dir,
      emptyOutDir: false,
      rolldownOptions: {
        input: join(here, "browser.mjs"),
        output: { entryFileNames: "run.js" },
      },
    },
  });
  await writeFile(join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><script type="module" src="/run.js"></script>');
  await symlink(join(source, "public/models"), join(dir, "models"), "dir");
  const wasm = require.resolve("onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm");
  await symlink(resolve(wasm, ".."), join(dir, "ort"), "dir");
  server = await preview({
    configFile: false,
    logLevel: "error",
    build: { outDir: dir },
    preview: { host: "127.0.0.1", port: 0 },
  });
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  const system = await browser.newBrowserCDPSession();
  const report = {
    split: options.split, repeats, chromium: browser.version(),
    notes: docKeys.length, queries: dataset.queries.length,
    judgmentsSha256: await hash(join(here, options.split + ".mjs")),
    results: {},
  };
  for (const [name, modelId] of Object.entries(models)) {
    if (options.models !== "both" && options.models !== name) continue;
    if (name === "neural") {
      report.wasmSha256 = await hash(wasm);
      report.modelSha256 = await hash(join(source, "public/models", modelId, "onnx/model_quantized.onnx"));
    }
    const runs = [];
    let quality;
    for (let i = 0; i < repeats; i++) {
      const context = await browser.newContext({ serviceWorkers: "block" });
      const blocked = [];
      await context.route("**/*", (route) => {
        const url = route.request().url();
        if (url.startsWith(origin)) return route.continue();
        blocked.push(new URL(url).origin);
        return route.abort();
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => console.error(error.message));
      await page.goto(origin);
      const cdp = await context.newCDPSession(page);
      const heap = async () => {
        await cdp.send("HeapProfiler.collectGarbage");
        return (await cdp.send("Runtime.getHeapUsage")).usedSize;
      };
      const before = await heap();
      // Only sample the benchmark browser's renderer, never arbitrary system processes.
      const { processInfo } = await system.send("SystemInfo.getProcessInfo");
      const rendererIds = processInfo.filter((p) => p.type === "renderer").map((p) => p.id);
      const rss = () => {
        if (!rendererIds.length || process.platform === "win32") return 0;
        const out = execFileSync("ps", ["-o", "rss=", "-p", rendererIds.join(",")], { encoding: "utf8" });
        return Math.max(0, ...out.trim().split(/\s+/).map(Number)) * 1024;
      };
      let peakRendererBytes = rss();
      const sample = setInterval(() => {
        try { peakRendererBytes = Math.max(peakRendererBytes, rss()); }
        catch { /* Browser lost its renderer. page.evaluate reports the failure. */ }
      }, 100);
      const measured = await page.evaluate(
        (params) => globalThis.measureLattice(params),
        {
          modelId,
          docs: Object.values(dataset.notes),
          queries: dataset.queries.map(([, q]) => q),
          details: !!options.details && i === 0,
        },
      ).finally(() => clearInterval(sample));
      peakRendererBytes = Math.max(peakRendererBytes, rss());
      const heapGrowthBytes = await heap() - before;
      await context.close();
      assert.deepEqual(blocked, [], "Unexpected external requests");
      const key = (i) => docKeys[i];
      const rankings = measured.rankings.map((row) => row.map(key));
      const edges = measured.edges.map((row) => row.map(key));
      const metrics = {
        backend: measured.backend,
        revision: measured.revision,
        zeroVectors: measured.zeroVectors,
        retrieval: retrievalMetrics(dataset.queries, rankings),
        graph: graphMetrics(dataset, edges),
      };
      if (quality) assert.deepEqual(quality, metrics, "Nonrepeatable quality results");
      quality = metrics;
      if (measured.details) report[name + "Details"] = { ...measured.details, rankings, edges };
      runs.push({ ...measured.timing, heapGrowthBytes, peakRendererBytes, cacheBytes: measured.cacheBytes });
    }
    const queries = runs.flatMap((r) => r.queryMs);
    const median = (key) => quantile(runs.map((r) => r[key]), 0.5);
    report.results[name] = {
      ...quality,
      timings: {
        indexMs: median("indexMs"), warmMs: median("warmMs"), editMs: median("editMs"),
        rebuildMs: median("rebuildMs"), serializeMs: median("serializeMs"),
        queryP50Ms: quantile(queries, 0.5), queryP95Ms: quantile(queries, 0.95),
        peakRendererBytes: median("peakRendererBytes"), heapGrowthBytes: median("heapGrowthBytes"), cacheBytes: median("cacheBytes"),
      },
    };
  }
  console.log(JSON.stringify(report, (_, value) =>
    typeof value === "number" ? Number(value.toFixed(5)) : value, 2));
} finally {
  await browser?.close();
  await server?.close();
  await rm(dir, { recursive: true, force: true });
}
