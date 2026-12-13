import assert from "node:assert/strict";
import { it } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultModel, digests, modelAssets } from "../scripts/model-assets.mjs";

it("identifies a missing, partial or changed offline model without requiring a network", t => {
  const root = mkdtempSync(join(tmpdir(), "lattice-assets-"));
  t.after(() => rmSync(root,{force:true, recursive:true}));
  const absent = modelAssets(root);
  assert.equal(absent.unexpected.length, Object.keys(digests).length);
  const model = join(root, "models", defaultModel);
  mkdirSync(model,{recursive:true});
  const config = join(model, "config.json");
  writeFileSync(config, "damaged");
  const partial = modelAssets(root);
  assert.notEqual(partial.fingerprint, absent.fingerprint);
  assert.ok(partial.unexpected.includes("config.json changed"));
  const result = spawnSync(process.execPath,
    ["scripts/download-model.mjs", "--out", join(root,"models")], { encoding: "utf8" });
  assert.equal(result.status,1);
  assert.match(result.stderr,/Unexpected model assets/);
  assert.equal(readFileSync(config,"utf8"), "damaged");
  writeFileSync(config, "different");
  assert.notEqual(modelAssets(root).fingerprint,partial.fingerprint);
  const check = spawnSync(process.execPath, ["scripts/check-offline.mjs",root],{encoding:"utf8"});
  assert.equal(check.status,1);
  assert.match(check.stderr,/tokenizer.json missing/);
  assert.match(check.stderr,/\.wasm missing/);
});
