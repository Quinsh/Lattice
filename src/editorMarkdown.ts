import { markSearchHit } from "./markSearchHit.ts";
import { checkbox, isChecked, taskMarkers } from "./markdownTasks.ts";
import type { Element, Root } from "hast";
import type { Link, Nodes } from "mdast";
import type {} from "remark-parse";
import type { Processor } from "unified";
import { linkedText, parseWikilinks, type Wikilink } from "./engine/wikilinks.ts";

export { authoredText, editorText } from "./lineEndings.ts";

// Never let Markdown choose a custom protocol, include credentials, supply
// email headers, or navigate the local WebView. The destination is confirmed
// separately before the user can open an external link.
export function externalDestination(href?: string): string | undefined {
  if (!href || /[\s\\\x00-\x1f\x7f]/u.test(href)) return;
  if (/^mailto:[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(href)) return href;
  if (!/^https?:\/\//i.test(href)) return;
  try {
    const url = new URL(href);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {
    // Malformed URLs stay visible as text.
  }
}

type LinkMap = Map<number, Wikilink>;
const indexLinks = (source: string) => new Map(parseWikilinks(source).map(link => [link.start, link]));

function wikiButton(link: Wikilink | undefined, original: string) {
  if (!link) return;
  return {
    type: "element" as const, tagName: "button",
    properties: { "data-target": link.target, "data-original": original },
    children: [{ type: "text" as const, value: link.alias || link.target }],
  };
}

// GFM turns email and web addresses into links and discards the surrounding
// text offsets. Protect wiki syntax before that pass, using only targets from
// the same parser as the graph. Escaped examples stay plain text.
export function previewWikilinks(source: string) {
  const links = indexLinks(source);
  const { markers, capture } = taskMarkers(source);
  function visit(node: Nodes) {
    if (!("children" in node) || node.type === "link" || node.type === "linkReference") return;
    const children: Nodes[] = node.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child.type !== "text") { visit(child); continue; }
      if (!/@|https?:\/\/|www\./i.test(child.value)) continue;
      const parts = linkedText<Link>(child, source, links, (link, original) => {
        const button = wikiButton(link, original);
        return {
          type: "link", url: "",
          data: { hName: button ? "button" : "span", hProperties: button?.properties },
          children: button?.children ?? [{ type: "text", value: original }],
        };
      });
      if (parts) children.splice(i, 1, ...parts);
    }
  }
  function beforeGfm(this: Processor) {
    const extensions = this.data().fromMarkdownExtensions ??= [];
    extensions.push(capture);
    if (source.includes("[[")) extensions.push({ transforms: [visit] });
  }
  return { beforeGfm, links, markers };
}

/** Attach source coordinates to GFM's own checkboxes. No raw HTML is parsed. */
export function enhancePreview(
  source: string, highlight?: string, links = indexLinks(source), markers?: ReadonlyMap<number, number>,
) {
  function visit(node: Element, item?: number) {
    if (node.position && /^(?:p|li|pre|h[1-6]|tr)$/.test(node.tagName)) {
      node.properties["data-source-block"] = node.position.start.offset;
      node.properties["data-source-end"] = node.position.end.offset;
    }
    if (node.tagName === "code" || node.tagName === "pre" || node.tagName === "a") return;
    if (node.tagName === "li") item = markers?.get(node.position?.start.offset ?? -1);
    if (node.tagName === "input" && node.properties.type === "checkbox" && item !== undefined) {
      const marker = checkbox.exec(source.slice(item));
      if (marker && node.properties.checked === isChecked(marker)) {
        node.properties["data-item"] = item;
        node.properties["aria-label"] = source.slice(item + marker[0].length, item + 140)
          .split(/[\r\n]/, 1)[0].trim() || "Task";
      }
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child.type === "element") visit(child, item);
      else if (links.size && child.type === "text") {
        const parts = linkedText(child, source, links, wikiButton);
        if (parts) node.children.splice(i, 1, ...parts);
      }
    }
  }
  return (root: Root) => {
    for (const node of root.children) if (node.type === "element") visit(node);
    if (highlight) markSearchHit(root, source, highlight);
  };
}
