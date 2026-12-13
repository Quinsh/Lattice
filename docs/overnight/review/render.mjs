// Run from the repository root after npm ci. Produce an offline review next to
// the local app. Markdown and PNGs remain the sources of truth for both views.
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import { resolve, relative, join } from "node:path";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
const dir = resolve("src-tauri/target/overnight"),
  output = join(dir, "Lattice Review.html");
const docroot = resolve("docs/overnight");
const text = (x) => readFileSync(x, "utf8");
const png = (x) => "data:image/png;base64," + readFileSync(x).toString("base64");
const icon = png("src-tauri/icons/icon.png");
const input = text(join(docroot, "FINAL_REPORT.md"));
const gallery = text(join(docroot, "GALLERY.md"));
const sl = (s) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number} _-]/gu, "")
    .replaceAll(" ", "-");
const images = Object.fromEntries(
  [...gallery.matchAll(/!\[([^\]]*)\]\((screenshots\/[\w.-]+)\)/g)].map((m) => [
    m[2],
    { alt: m[1], src: png(join(docroot, m[2])) },
  ]),
);
assert.equal(Object.keys(images).length, 31);
const headings = [];
const link = (s) => {
  if (s.startsWith("#")) return s;
  const [pathname, hash] = s.split("#");
  const file = resolve(docroot, pathname);
  assert(existsSync(file), s);
  if (file === join(docroot, "GALLERY.md")) return "#gallery";
  if (file === join(docroot, "FINAL_REPORT.md")) return "#report";
  return encodeURI(relative(dir, file)) + (hash ? "#" + hash : "");
};
const components = {
  a: ({ href, children }) => h("a", { href: link(href) }, children),
  img: ({ src, alt }) =>
    h(
      "button",
      { type: "button", className: "enlarge", "aria-label": "Enlarge " + alt },
      h("img", { src: images[src].src, alt, loading: "lazy" }),
    ),
  table: ({ children }) => h("div", { className: "data" }, h("table", null, children)),
  h2: ({ children }) => {
    const id = sl(children);
    headings.push({ id, label: children });
    return h("h2", { id }, children);
  },
  h3: ({ children }) => h("h3", { id: sl(children) }, children),
};
const render = (source) => renderToStaticMarkup(h(Markdown, { components, remarkPlugins: [gfm] }, source));
const main = render(input.slice(input.indexOf("## Executive summary")));
const named = {
  "Executive summary": "Summary",
  "Open the improved app": "Open Lattice",
  "Ten things to try": "Ten things to try",
  "What changed and why": "What changed",
  "Retrieval and graph quality": "Search quality",
  "Performance and spatial measurements": "Performance",
  "What was verified": "Verification",
  "Decisions worth reviewing": "Product choices",
  "Remaining exposure and next cycle": "Next cycle",
  "Git handoff": "Git and rebuild",
};
const nav = headings
  .map(({ id, label }) => '<a href="#' + id + '">' + (named[label] || label) + "</a>")
  .join("");
const appendix = render(gallery.slice(gallery.indexOf("## Writing and navigation")));
const note = render(gallery.split("\n\n")[2]);
const names = [
  ["canvas", "Map"],
  ["reader", "Reading"],
  ["search", "Search"],
  ["options", "Options"],
  ["spaces", "Spaces"],
  ["empty", "First launch"],
];
function fig(key, stage) {
  const image = images["screenshots/" + stage + "-" + key + ".png"];
  return h(
    "figure",
    {},
    h("figcaption", {}, stage === "before" ? "Before" : "After"),
    h(
      "button",
      { type: "button", className: "enlarge", "aria-label": "Enlarge " + image.alt },
      h("img", { src: image.src, alt: image.alt, loading: "lazy" }),
    ),
  );
}
const pairs = names
  .map(([k], i) =>
    renderToStaticMarkup(
      h("div", { className: "pair", id: "pair-" + k, hidden: i !== 0 }, fig(k, "before"), fig(k, "after")),
    ),
  )
  .join("");
const select = names
  .map(
    ([k, name], i) =>
      '<button type="button" aria-pressed="' + !i + '" aria-controls="pair-' + k + '">' + name + "</button>",
  )
  .join("");
const tpl = text(new URL("./template.html", import.meta.url));
const content = { icon, nav, main, note, appendix, pairs, select };
const html = tpl.replace(/@@(\w+)@@/g, (_, k) => {
  assert(content[k]);
  return content[k];
});
mkdirSync(dir, { recursive: true });
writeFileSync(output, html);
console.log(output, html.length);
