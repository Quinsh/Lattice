import { after, beforeEach } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

// One loopback server and browser per test file. A top-level before hook
// can run without its after hook when a name filter excludes the whole file.
// Only launch once a selected test actually runs.
let server;
export let browser, origin;
beforeEach(async () => {
  if (browser) return;
  server ??= await preview({ configFile: false, logLevel: "error", preview: { host: "127.0.0.1", port: 0 } });
  origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
});
after(async () => {
  try { await browser?.close(); }
  finally { await server?.close(); }
});
