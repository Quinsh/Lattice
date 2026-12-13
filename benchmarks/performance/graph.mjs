// npm run build, then compare the current scorer against a local source archive.
// OLD=$(mktemp -d)
// git archive ecc6456 src package.json | tar -x -C "$OLD"
// ln -s "$PWD/node_modules" "$OLD/node_modules"
// node benchmarks/performance/graph.mjs "$OLD" 3 500,1000,5000 minilm
// Use "fallback" in place of "minilm" to measure the local text model.
import assert from "node:assert/strict";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { build, preview } from "vite";

// Time graph scoring only. One shared set of vectors keeps model variance
// out of the comparison. Include unrounded nominations and a fixed sample
// of dynamic pin candidates in the digest, in addition to visible edges.
const [base, repeats = "3", counts = "500,1000,5000", backend = "fallback"] = process.argv.slice(2);
assert(base && ["minilm", "fallback"].includes(backend));
const sizes = [...new Set(counts.split(",").map(Number))], runs = Number(repeats);
assert(sizes.every(n => Number.isInteger(n) && n > 128) && Number.isInteger(runs) && runs > 0);
const prompts = [
  "# Random walks\n\nHow often does the walker return to the origin?\n\nSee [[Markov chains]] for the seminar.",
  "# Markov chains\n\nLong-run behavior and transition probabilities.\n\n- [ ] Draw a transition diagram\n- [x] Review the recurrence proof",
  "- [ ] Reserve the seminar room for Friday", "서울 여행\n북촌에서 아침 산책",
  "臺北散步\n傍晚到河邊看夕陽。", "Winter light on the river\nTry a longer exposure after sunset.",
  "- [x] Pick up the film scans", "# Reading group\n\nDiscuss random walks and stopping times next week.",
  "Coffee with Mina at 10\nBring the photos from Seoul.",
];

// Compile both scorers in memory. Serve only the local model and ONNX runtime from dist.
const bundle = await build({ configFile: false, logLevel: "error", publicDir: false, build: {
  write: false, minify: true, target: "es2022", rolldownOptions: {
    input: {
      before: resolve(base, "src/engine/graphScorer.ts"),
      after: resolve("src/engine/graphScorer.ts"),
      vectors: resolve("src/engine/embedder.ts"),
    },
    preserveEntrySignatures: "strict",
    output: { format: "es", entryFileNames: "[name].js" },
  },
} });
const files = new Map(bundle.output.map(file => ["/" + file.fileName, file]));
const server = await preview({ configFile: false, logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
const origin = new URL(server.resolvedUrls.local[0]).origin;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.context().route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
      if (/^\/(models|ort)\//.test(url.pathname)) return route.continue();
      const file = files.get(url.pathname);
      if (file) return route.fulfill({
        contentType: "text/javascript", body: file.type === "chunk" ? file.code : file.source,
      });
    }
    errors.push("Unexpected request " + url.pathname);
    return route.abort();
  });
  await page.goto(origin);
  const report = await page.evaluate(async ({ prompts, backend, runs, sizes }) => {
    const { WebWorkerEmbedder, prepareModelInput } = await import("/vectors.js");
    const before = await import("/before.js"), after = await import("/after.js");
    const modelId = backend === "minilm" ? "Xenova/all-MiniLM-L6-v2" : "local-hybrid-v2";
    const embedder = new WebWorkerEmbedder(modelId);
    const records = Array.from({ length: Math.max(...sizes) + 1 }, (_, i) => ({
      id: "n" + String(i).padStart(6, "0"), date: "2026-12-01",
      text: prompts[i % prompts.length] + " · " + i, isTask: false, isCompleted: false,
    }));
    await embedder.ensureInitialized();
    const started = performance.now();
    const vectors = await embedder.embedBatch(records.map(prepareModelInput));
    const embedMs = Math.round(performance.now() - started);
    if (embedder.activeModelRevision !== modelId || vectors.some(v => v.length !== 384)) {
      throw new Error("The requested model was unavailable");
    }
    const entries = new Map(records.map((n, i) => [n.id, { vector: vectors[i] }]));
    const config = { modelId, enableContextRules: true, maxNominationsPerNote: 3, deferLayout: true };
    const measurements = [];
    for (let run = 0; run < runs; run++) for (const size of sizes) {
      for (const scorer of run % 2 ? [after, before] : [before, after]) {
        const index = { revision: modelId, entries: new Map(entries) };
        const notes = records.slice(0, size);
        let previous;
        for (const step of ["initial", "edit", "append", "unchanged"]) {
          if (step === "edit") {
            notes[53] = { ...notes[53], text: records[54].text };
            index.entries.set(notes[53].id, entries.get(notes[54].id));
          }
          if (step === "append") notes.push(records[size]);
          const start = performance.now();
          const { memo, edges, pinCandidates } = await scorer.scoreGraph(
            notes, index, backend === "minilm" ? 0.26 : 0.34, config, { includePins: true, previous },
          );
          const ms = Math.round((performance.now() - start) * 10) / 10;
          previous = memo;
          const pins = new Map(notes.filter((_, i) => i % 127 === 0).map(n => [n.id, n]));
          const data = JSON.stringify([edges, memo.nominations, notes.map(n => pinCandidates.get(n.id, pins))]);
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
          const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
          measurements.push({ variant: scorer === before ? "before" : "after", size, step, ms, hash });
        }
      }
    }
    return { modelId, embedMs, vectors: vectors.length, measurements };
  }, { prompts, backend, sizes, runs });
  assert.deepEqual(errors, []);
  const { measurements, ...metadata } = report;
  const results = [];
  for (const size of sizes) for (const step of ["initial", "edit", "append", "unchanged"]) {
    const rows = measurements.filter(r => r.size === size && r.step === step);
    assert.equal(new Set(rows.map(r => r.hash)).size, 1, "Graph mismatch at " + size + " " + step);
    const sample = variant => {
      const ms = rows.filter(r => r.variant === variant).map(r => r.ms);
      const sorted = ms.toSorted((a, b) => a - b);
      const medianMs = (sorted[Math.floor((runs - 1) / 2)] + sorted[Math.floor(runs / 2)]) / 2;
      return { ms, medianMs };
    };
    results.push({ size, step, before: sample("before"), after: sample("after"), sha256: rows[0].hash });
  }
  console.log(JSON.stringify({ cpu: cpus()[0].model, chromium: browser.version(), ...metadata, results }, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
