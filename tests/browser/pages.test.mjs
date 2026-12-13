import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { build } from "vite";

test("Pages renders on a phone even when only the HTML response arrives", async t => {
  const { output } = await build({
    root: "site", base: "./", logLevel: "error", build: { write: false },
  });
  const html = output.find(file => file.fileName === "index.html").source;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());

  for (const mode of ["animated", "no script", "no observers", "reduced motion"]) {
    await t.test(mode, async t => {
      const page = await browser.newPage({
        viewport: { width: 320, height: 667 }, isMobile: true, hasTouch: true,
        javaScriptEnabled: mode !== "no script",
        reducedMotion: mode === "reduced motion" ? "reduce" : "no-preference",
      });
      t.after(() => page.close());
      if (mode === "no observers") {
        await page.addInitScript(() => {
          delete window.IntersectionObserver;
          delete window.ResizeObserver;
        });
      }
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const url = "https://example.test/Lattice/";
      await page.route("**/*", route => {
        if (route.request().url() === url)
          return route.fulfill({ contentType: "text/html", body: html });
        errors.push(route.request().url());
        return route.abort();
      });
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      assert.ok(await page.getByRole("heading", { name: "Lattice" }).isVisible());
      assert.ok(await page.getByRole("link", { name: "Download for Mac" }).isVisible());
      const scene = page.locator(".constellation");
      const animations = await scene.evaluate(el => el.getAnimations({ subtree: true })
        .map(animation => animation.animationName).filter(Boolean));
      if (mode === "animated") assert.ok(animations.includes("orbit"));
      else assert.deepEqual(animations, []);
      assert.ok(await page.locator(".creek .pinned").isVisible());
      if (mode === "animated") {
        // Finish the introductory animations without waiting through their delays.
        await scene.evaluate(el => {
          for (const animation of el.getAnimations({ subtree: true })) {
            if (Number.isFinite(animation.effect.getComputedTiming().endTime)) animation.finish();
          }
        });
      }
      assert.equal(await page.locator(".note").evaluateAll(notes => notes.filter(note => {
        const rect = note.getBoundingClientRect();
        const style = getComputedStyle(note);
        return style.visibility === "visible" && style.opacity === "1" && rect.left >= 0 && rect.right <= innerWidth;
      }).length), 5);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
    });
  }
});
