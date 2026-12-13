#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { defaultModel, revision, digests, sha256 } from "./model-assets.mjs";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const SUPPORTED_MODELS = {
  "Xenova/bge-small-en-v1.5": {
    threshold: 0.56,
    description: "Optional 384-D English sentence encoder (quantized ONNX)",
  },
  "Xenova/all-MiniLM-L6-v2": {
    threshold: 0.26,
    description: "Lattice default 384-D MiniLM encoder (quantized ONNX)",
  },
};

const MODEL_FILES = [
  { repoPath: "config.json", required: true },
  { repoPath: "tokenizer.json", required: true },
  { repoPath: "tokenizer_config.json", required: true },
  { repoPath: "special_tokens_map.json", required: false },
  { repoPath: "vocab.txt", required: false },
  { repoPath: "onnx/model_quantized.onnx", required: true },
];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT_ROOT = path.resolve(__dirname, "..", "public", "models");
const DEFAULT_MODEL = defaultModel;

function printUsage() {
  const modelsList = Object.entries(SUPPORTED_MODELS)
    .map(([id, meta]) => `  - ${id} (threshold ${meta.threshold}): ${meta.description}`)
    .join("\n");

  console.log(`Download quantized ONNX model assets from Hugging Face for offline Lattice builds.

Usage:
  node scripts/download-model.mjs [options]

Options:
  --model <id>   Model ID to download (default: ${DEFAULT_MODEL})
  --out <dir>    Target root directory (default: public/models)
  --force        Re-download and overwrite existing files
  -h, --help     Show this help message

Supported models:
${modelsList}
`);
}

function parseArgs(argv) {
  let modelId = DEFAULT_MODEL;
  let outRoot = DEFAULT_OUT_ROOT;
  let force = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--model") {
      const value = argv[++i];
      if (!value) throw new Error("Missing value for --model");
      modelId = value;
    } else if (arg.startsWith("--model=")) {
      modelId = arg.slice("--model=".length);
    } else if (arg === "--out") {
      const value = argv[++i];
      if (!value) throw new Error("Missing value for --out");
      outRoot = path.resolve(value);
    } else if (arg.startsWith("--out=")) {
      outRoot = path.resolve(arg.slice("--out=".length));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { modelId, outRoot, force, help };
}

async function fileExistsNonEmpty(filePath) {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function verify(file, digest) {
  if (digest && sha256(file) !== digest) {
    throw new Error("Unexpected model assets at " + file + ". Check the file before using --force.");
  }
}

async function downloadFile(url, destPath, { required, force, digest }) {
  if (!force && (await fileExistsNonEmpty(destPath))) {
    verify(destPath, digest);
    const info = await stat(destPath);
    console.log(`  [skip] ${destPath} (${formatBytes(info.size)})`);
    return;
  }

  const response = await fetch(url, { redirect: "follow" });
  if (response.status === 404 && !required) {
    console.log(`  [skip] ${url} (optional file not present on repo)`);
    return;
  }
  if (!response.ok || !response.body) {
    throw new Error(
      `Failed to fetch ${url}: HTTP ${response.status} ${response.statusText}`,
    );
  }

  await mkdir(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${randomUUID()}.tmp`;

  try {
    await pipeline(
      Readable.fromWeb(response.body),
      createWriteStream(tmpPath, { flags: "wx" }),
    );
    verify(tmpPath, digest);
    await rename(tmpPath, destPath);
    const info = await stat(destPath);
    console.log(`  [ok]   ${destPath} (${formatBytes(info.size)})`);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (parsed.help) {
    printUsage();
    return;
  }

  const { modelId, outRoot, force } = parsed;
  if (!Object.prototype.hasOwnProperty.call(SUPPORTED_MODELS, modelId)) {
    console.error(
      `Error: Unsupported model "${modelId}". Expected one of: ${Object.keys(SUPPORTED_MODELS).join(", ")}.`,
    );
    process.exitCode = 1;
    return;
  }

  const targetDir = path.join(outRoot, ...modelId.split("/"));
  console.log(`Downloading ${modelId} -> ${targetDir}`);

  const version = modelId === defaultModel ? revision : "main";
  for (const entry of MODEL_FILES) {
    const url = `https://huggingface.co/${modelId}/resolve/${version}/${entry.repoPath}`;
    const destPath = path.join(targetDir, ...entry.repoPath.split("/"));
    const digest = modelId === defaultModel ? digests[entry.repoPath] : undefined;
    await downloadFile(url, destPath, { required: entry.required || !!digest, force, digest });
  }

  console.log(`\nDone. Offline assets ready under ${targetDir}`);
  if (modelId !== defaultModel) console.log("This optional model does not change the active encoder in src/useSpaceIndex.ts.");
  else if (outRoot === DEFAULT_OUT_ROOT) console.log("Run npm run build and npm run check:offline to verify the packaged web assets.");
}

main().catch((err) => {
  console.error(`\nDownload failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
