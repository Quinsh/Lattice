#!/usr/bin/env node
// Verify the output tree without downloading anything or starting the app.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { defaultModel, revision, modelAssets, sha256 } from "./model-assets.mjs";

const require = createRequire(import.meta.url);
const root = resolve(process.argv[2] ?? "dist");
const { unexpected } = modelAssets(root);
for (const suffix of ["wasm", "mjs"]) {
  const name = "ort-wasm-simd-threaded.asyncify." + suffix;
  const expected = sha256(require.resolve("onnxruntime-web/" + name));
  try {
    if (sha256(join(root, "ort", name)) !== expected) unexpected.push(name + " changed");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    unexpected.push(name + " missing");
  }
}
if (unexpected.length) {
  console.error("Offline asset check failed in " + root);
  console.error(unexpected.join("\n"));
  console.error("Check public/models with node scripts/download-model.mjs, then rebuild with npm run build.");
  process.exitCode = 1;
} else {
  console.log("Verified " + defaultModel + " at " + revision + " and the installed ONNX runtime in " + root);
}
