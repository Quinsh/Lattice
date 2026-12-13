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
      assert.ok(await page.locator(".cluster .pinned").isVisible());
      if (mode === "animated") {
        // Finish the introductory animations without waiting through their delays.
        await scene.evaluate(el => {
          for (const animation of el.getAnimations({ subtree: true })) {
            if (Number.isFinite(animation.effect.getComputedTiming().endTime)) animation.finish();
          }
        });
      }
      assert.equal(await scene.locator(".cluster .note").count(), 3);
      assert.equal(await scene.locator(".pinned").count(), 1);
      assert.equal(await scene.locator(".thread").count(), 2);
      assert.deepEqual(await scene.locator(".task").allTextContents().then(texts => texts.map(text => text.trim())), [
        "contact Kai - closhuh@gmail.com",
        "go to a fun trip with Lotus",
      ]);
      assert.deepEqual(await scene.getByRole("link").evaluateAll(links => links.map(link => link.href)), [
        "https://inari.jp/en/",
        "https://www.kiyomizudera.or.jp/en/",
        "mailto:closhuh@gmail.com",
      ]);
      for (const link of await scene.getByRole("link").all()) {
        await link.evaluate(a => a.scrollIntoView({ block: "center" }));
        assert.ok(await link.evaluate(a => {
          const box = a.getBoundingClientRect();
          return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === a;
        }), "The writing cursor must not intercept taps");
      }
      const [total, ...costs] = await scene.locator(".budget data").evaluateAll(items => items.map(item => Number(item.value)));
      assert.equal(costs.reduce((sum, amount) => sum + amount, 0), total);
      const visible = await scene.locator(".note").evaluateAll(notes => notes
        .filter(note => {
          const style = getComputedStyle(note);
          return style.visibility === "visible" && style.opacity === "1";
        })
        .map(note => note.getBoundingClientRect().toJSON()));
      assert.equal(visible.length, 5);
      for (const [index, card] of visible.entries()) {
        assert.ok(card.left >= 0 && card.right <= page.viewportSize().width);
        for (const other of visible.slice(0, index)) {
          assert.ok(card.left >= other.right || card.right <= other.left ||
            card.top >= other.bottom || card.bottom <= other.top, "Notes must stay separate");
        }
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
    });
  }
});
