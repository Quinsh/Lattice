/**
 * Web Worker for local air-gapped ONNX sentence embedding inference via
 * `@huggingface/transformers` (Transformers.js + WASM).
 *
 * Configures `allowRemoteModels = false`, `localModelPath = "/models/"`,
 * and single-threaded local WASM (`wasmPaths = "/ort/"`, `numThreads = 1`)
 * so both browser dev builds and packaged Tauri WKWebView run with zero
 * network calls and without requiring `SharedArrayBuffer` COOP/COEP headers.
 */

import { env, pipeline } from "@huggingface/transformers";
import { EMBEDDING_DIMENSION, isLocalModel, l2Normalize } from "./embedder.ts";
import type { EmbeddingModelId } from "./types.ts";

type FeatureExtractor = (
  texts: string | string[],
  options?: { pooling?: "mean" | "cls" | "none"; normalize?: boolean },
) => Promise<{
  data: Float32Array | number[];
  dims?: number[];
}>;

type WorkerInboundMessage =
  | { type: "init"; modelId?: EmbeddingModelId }
  | { type: "embed"; id: number; text: string }
  | { type: "embedBatch"; id: number; texts: string[] };

let extractor: FeatureExtractor | null = null;
let loadedModelId: string | null = null;

async function initModel(modelId: EmbeddingModelId): Promise<boolean> {
  if (extractor && loadedModelId === modelId) {
    return true;
  }

  try {
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = "/models/";
    // A persistent Transformers.js cache uses the path as its key across
    // upgrades. Only the files in this build match the index fingerprint.
    env.useBrowserCache = false;
    env.useWasmCache = false;

    const wasmCfg = env.backends?.onnx?.wasm;
    if (wasmCfg) {
      wasmCfg.wasmPaths = "/ort/";
      wasmCfg.numThreads = 1;
    }

    extractor = (await pipeline("feature-extraction", modelId, {
      local_files_only: true,
      dtype: "q8",
    })) as unknown as FeatureExtractor;
    loadedModelId = modelId;
    return true;
  } catch {
    extractor = null;
    loadedModelId = null;
    return false;
  }
}

async function computeEmbeddings(texts: string[]): Promise<number[][]> {
  if (!extractor) {
    throw new Error("ONNX feature-extraction pipeline is not initialized");
  }
  if (texts.length === 0) return [];

  const output = await extractor(texts, {
    pooling: "mean",
    normalize: true,
  });

  const width = output.dims?.at(-1) ?? EMBEDDING_DIMENSION;
  if (width !== EMBEDDING_DIMENSION || output.data.length !== texts.length * width) {
    throw new Error("Unexpected embedding tensor shape");
  }
  const vectors: number[][] = [];
  for (let row = 0; row < texts.length; row++) {
    vectors.push(l2Normalize(output.data.slice(row * width, (row + 1) * width)));
  }
  return vectors;
}

const workerScope =
  typeof self !== "undefined" && typeof self.postMessage === "function"
    ? (self as unknown as {
        onmessage: ((event: MessageEvent<WorkerInboundMessage>) => void) | null;
        postMessage: (message: unknown) => void;
      })
    : null;

if (workerScope) {
  workerScope.onmessage = async (event: MessageEvent<WorkerInboundMessage>) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "init") {
      const modelId: EmbeddingModelId =
        msg.modelId && !isLocalModel(msg.modelId)
          ? msg.modelId
          : "Xenova/all-MiniLM-L6-v2";
      const ok = await initModel(modelId);
      workerScope.postMessage(
        ok ? { type: "ready", modelId } : { type: "unavailable", modelId },
      );
      return;
    }

    if (msg.type === "embed") {
      try {
        const vectors = await computeEmbeddings([msg.text]);
        workerScope.postMessage({ type: "result", id: msg.id, vectors });
      } catch (err) {
        workerScope.postMessage({
          type: "error",
          id: msg.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.type === "embedBatch") {
      try {
        const vectors = await computeEmbeddings(msg.texts);
        workerScope.postMessage({ type: "result", id: msg.id, vectors });
      } catch (err) {
        workerScope.postMessage({
          type: "error",
          id: msg.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };
}
