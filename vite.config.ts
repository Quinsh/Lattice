import { createReadStream, cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import tailwind from "@tailwindcss/vite";
import { modelAssets } from "./scripts/model-assets.mjs";

const require = createRequire(import.meta.url);
const localModel = modelAssets("public");
const runtime = "ort-wasm-simd-threaded.asyncify";
const runtimeFile = (name: string) => require.resolve("onnxruntime-web/" + name);

// Serve the local runtime as static bytes. Vite otherwise treats the dynamically
// imported .mjs under public/ as application source and opens an error overlay.
function localInference(): Plugin {
  return {
    name: "lattice-local-inference",
    buildStart() {
      if (localModel.unexpected.length) {
        this.warn("MiniLM assets are missing or changed. Local fallback stays available. " +
          "Run node scripts/download-model.mjs before building a neural bundle.");
      }
    },
    configureServer(server) {
      server.middlewares.use("/ort", (req, res, next) => {
        const name = req.url?.split("?")[0].slice(1);
        if (name !== runtime + ".mjs" && name !== runtime + ".wasm") return next();
        res.setHeader("Content-Type", name.endsWith("mjs") ? "text/javascript" : "application/wasm");
        createReadStream(runtimeFile(name)).on("error", next).pipe(res);
      });
    },
    writeBundle({ dir }) {
      if (!dir) return;
      // Legacy public/ort/ contains four runtime variants. Use the locked npm
      // version and package only the pair used by our single-threaded worker.
      if (existsSync("public")) {
        for (const item of readdirSync("public")) {
          if (item !== "ort") cpSync(join("public", item), join(dir, item), { recursive: true });
        }
      }
      mkdirSync(join(dir, "ort"), { recursive: true });
      for (const ext of ["mjs", "wasm"]) {
        const name = runtime + "." + ext;
        cpSync(runtimeFile(name), join(dir, "ort", name));
      }
    },
  };
}

export default defineConfig({
  plugins: [tailwind(), localInference()],
  define: { __LATTICE_MODEL_FINGERPRINT__: JSON.stringify(localModel.fingerprint) },
  optimizeDeps: { include: ["@huggingface/transformers"] },
  server: { port: 1420, strictPort: true },
  build: { copyPublicDir: false },
  worker: {
    rolldownOptions: {
      output: {
        // Reuse the worker dependency's emitted WASM instead of packaging it twice.
        assetFileNames: asset => asset.names.some(name => name.endsWith(runtime + ".wasm"))
          ? "ort/[name][extname]" : "assets/[name]-[hash][extname]",
      },
    },
  },
});
