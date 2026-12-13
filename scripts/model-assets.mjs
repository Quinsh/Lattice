// The exact MiniLM inputs used by the offline evaluation. A model upgrade
// should change the reviewed revision and hashes in one place.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const defaultModel = "Xenova/all-MiniLM-L6-v2";
export const revision = "751bff37182d3f1213fa05d7196b954e230abad9";
export const digests = {
  "config.json": "7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7",
  "tokenizer.json": "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
  "tokenizer_config.json": "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
  "special_tokens_map.json": "b6d346be366a7d1d48332dbc9fdf3bf8960b5d879522b7799ddba59e76237ee3",
  "vocab.txt": "07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3",
  "onnx/model_quantized.onnx": "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
};

export function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

// Fingerprint the actual local files, even in a development checkout with
// a different tokenizer or missing model. This is done once at build time.
export function modelAssets(root) {
  const unexpected = [];
  const fingerprint = createHash("sha256");
  for (const [name, expected] of Object.entries(digests)) {
    let value;
    try {
      value = sha256(join(root, "models", defaultModel, name));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      value = "missing";
    }
    fingerprint.update(name + "=" + value + "\n");
    if (value !== expected) unexpected.push(name + (value === "missing" ? " missing" : " changed"));
  }
  return { fingerprint: fingerprint.digest("hex"), unexpected };
}
