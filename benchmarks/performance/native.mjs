// Paired, instrumented macOS startup. Each build has its own throwaway
// identifier. The temporary binaries can read only the synthetic fixture
// through their note and cache commands. Never launch the normal app here.
import { corpus } from "./fixtures.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync } from "node:fs";
import { cpus, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [before = "e02461b", after = "HEAD", count = "100", times = "5"] = process.argv.slice(2);
const size = Number(count), runs = Number(times);
assert(platform() === "darwin" && Number.isSafeInteger(size) && size > 0 && Number.isSafeInteger(runs) && runs > 0);
assert(existsSync("public/ort/ort-wasm-simd-threaded.asyncify.wasm"));
assert(existsSync("public/models/Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx"));
const fixture = Object.entries(corpus(size)).map(([id, value]) => [id + ".md", value]);
const temp = mkdtempSync(join(tmpdir(), "lattice-native-timing-"));
const id = "local.lattice.timings.b" + randomUUID().replaceAll("-", "");
const text = path => readFileSync(path, "utf8");
const run = (cmd, args, opts) => execFileSync(cmd, args, {encoding:"utf8", ...opts})?.trim();
const log = (...values) => console.error(...values);

// Send the same small IPC messages on each build. frameMs is a two-RAF
// proxy for visible cards. An OS paint or display refresh isn't measured.
const probe = `
import { invoke } from "@tauri-apps/api/core";
let inputs = 0, enabled = false;
const send = (mark: string) => invoke("bench_stamp", { mark, inputs });
const post = Worker.prototype.postMessage;
Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
  if (message?.type === "embedBatch") inputs += message.texts.length;
  Reflect.apply(post, this, [message, ...rest]);
};
const observer = new MutationObserver(() => {
  if (!enabled && document.querySelector(".capture:enabled")) {
    enabled = true;
    void send("capture");
  }
  if (!enabled || document.querySelector(".space-map[aria-busy=true]")) return;
  const cards = document.querySelectorAll("[data-note-id]");
  if (cards.length !== ${size} || getComputedStyle(cards[0]).visibility === "hidden") return;
  observer.disconnect();
  void send("cards");
  requestAnimationFrame(() => requestAnimationFrame(() => {
    void send("frame");
    // Wait for any late vector requests, layout and indexing to finish.
    const timer = setInterval(async () => {
      if (await send("check")) clearInterval(timer);
    }, 800);
  }));
});
observer.observe(document, {subtree:true,childList:true,attributes:true,attributeFilter:["disabled","aria-busy"]});
`;

const stamps = `
static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
fn mark_time(mark: &str, inputs: u32) {
    let elapsed = START.get().unwrap().elapsed().as_secs_f64() * 1000.;
    println!("BENCH {mark} {elapsed:.1} {inputs}");
}
#[tauri::command]
fn bench_stamp(app: tauri::AppHandle, mark: String, inputs: u32) -> bool {
    mark_time(&mark, inputs);
    if mark != "check" { return false; }
    let (_, path) = semantic_cache_path(&app, "").unwrap();
    if !path.is_file() { return false; }
    let raw = std::fs::read_to_string(path).unwrap();
    if raw.matches("\\\"autoPosition\\\"").count() != ${size} { return false; }
    app.exit(0);
    true
}
`;

function replace(source, needle, replacement) {
  assert.equal(source.split(needle).length, 2, "Expected one occurrence of " + needle);
  return source.replace(needle, () => replacement);
}
function build(revision, variant) {
  const hash = run("git", ["rev-parse", "--verify", "--end-of-options", revision + "^{commit}"]);
  const dir = join(temp, variant);
  const notes = join(dir, "fixture"), cache = join(dir, "derived");
  mkdirSync(dir);
  const archive = join(dir,"test.tar");
  run("git", ["archive", "--output", archive, hash, "src", "src-tauri", "index.html", "tsconfig.json",
    "vite.config.ts", "package.json", "package-lock.json", ...(variant === "after" ? ["scripts"] : [])]);
  run("tar", ["-xf", archive, "-C", dir]);
  for (const name of ["node_modules","public"]) symlinkSync(resolve(name), join(dir, name));
  const main = join(dir, "src/main.tsx"), rust = join(dir, "src-tauri/src/main.rs");
  const cfg = join(dir, "src-tauri/tauri.conf.json");
  const config = JSON.parse(text(cfg));
  const name = "Lattice Timing " + variant;
  config.identifier = id + "." + variant;
  config.productName = name;
  config.app.windows[0].title = name;
  writeFileSync(cfg, JSON.stringify(config));
  const source = replace(text(main), variant === "before" ? 'localStorage.getItem("lattice-dir")' :
    'preferred("lattice-dir")', 'String("")');
  writeFileSync(main, 'import "./timing";\n' + source);
  writeFileSync(join(dir, "src/timing.ts"), probe);
  // Remove both the default Documents path and the user-selected folder
  // route. Pin the cache even though the app identifier is also isolated.
  let code = text(rust);
  const start = code.indexOf("    let path = if dir.is_empty() {");
  const end = code.indexOf("\n    };", start);
  assert(start > 0 && end > start && code.slice(start,end).includes('"SpatialNotes"'));
  code = code.slice(0,start) + "    let path = PathBuf::from(" + JSON.stringify(notes) + ");" + code.slice(end+7);
  code = replace(code, "app.path().app_cache_dir().map_err(|e| e.to_string())?", "PathBuf::from(" + JSON.stringify(cache) + ")");
  assert(!code.includes("document_dir()") && !code.includes("app_cache_dir()") && !code.includes("PathBuf::from(dir)"));
  code = replace(code, "fn main() {", stamps + '\nfn main() {\n    START.set(std::time::Instant::now()).unwrap();');
  code = replace(code, "tauri::generate_handler![", "tauri::generate_handler![bench_stamp,");
  const persisted = "tmp.persist(&cache_path).map_err(|e| e.to_string())?;";
  code = replace(code, persisted, persisted + '\n        mark_time("cache", 0);');
  writeFileSync(rust, code);
  const target = join(temp, "target");
  log("Building", variant, hash);
  run("npm", ["run","tauri","--","build","--bundles","app"], {
    cwd: dir, stdio:["ignore","ignore","inherit"], env: {...process.env,CARGO_TARGET_DIR:target,CARGO_NET_OFFLINE:"true"},
  });
  const app = join(target, "release/bundle/macos", name + ".app");
  assert.equal(run("plutil", ["-extract","CFBundleIdentifier","raw",join(app,"Contents/Info.plist")]), config.identifier);
  // Keep a distinct copy even if the next bundle replaces Cargo outputs.
  const binary = join(dir, name + ".app");
  cpSync(app, binary, {recursive:true});
  return { variant, hash, file:join(binary, "Contents/MacOS/lattice"), notes, cache };
}

function trial({ variant, file, notes, cache }, repetition, warm) {
  if (!warm) {
    for (const path of [notes,cache]) {
      rmSync(path, {recursive:true, force:true});
      mkdirSync(path);
    }
    for (const [base,value] of fixture) writeFileSync(join(notes,base),value);
  }
  const output = run(file, [], {timeout: 120000, killSignal:"SIGKILL", stdio:["ignore","pipe","inherit"]});
  const row = { variant, repetition, warm };
  for (const [,label,ms,n] of output.matchAll(/^BENCH (\w+) ([\d.]+) (\d+)$/gm)) {
    if (label === "check") row.inputs = Number(n);
    else row[label + "Ms"] = Number(ms);
  }
  for (const key of ["captureMs","cardsMs","frameMs","inputs"]) assert(Number.isFinite(row[key]), output);
  assert.equal(row.inputs, warm ? 0 : size, output);
  if (!warm) assert(row.cacheMs > 0);
  const files = readdirSync(cache).filter(path => path.startsWith("semantic-cache-"));
  assert.equal(files.length, 1);
  const result = JSON.parse(text(join(cache,files[0])));
  assert.match(result.modelRevision,/MiniLM/);
  assert.equal(Object.keys(result.entries).length, size);
  assert(Object.values(result.entries).every(e => e.vector.length === 384 && e.autoPosition));
  for (const [base,value] of fixture) assert.equal(text(join(notes,base)),value);
  log(JSON.stringify(row));
  return row;
}

try {
  const a = build(before,"before"), b = build(after,"after"), trials = [];
  for (let i = 0; i < runs; ++i) {
    for (const app of i%2 ? [b,a] : [a,b]) {
      for (const warm of [false,true]) trials.push(trial(app, i+1, warm));
    }
  }
  console.log(JSON.stringify({ cpu:cpus()[0].model, darwin:release(), before:a.hash, after:b.hash, size, runs, trials },null,2));
} finally {
  rmSync(temp,{recursive:true,force:true});
}
