import { markSearchHit } from "./markSearchHit.ts";
import { checkbox, isChecked, taskMarkers } from "./markdownTasks.ts";
import type { Element, Root, Text } from "hast";
import type { Link, Nodes } from "mdast";
import type {} from "remark-parse";
import type { Processor } from "unified";
import { linkedText, parseWikilinks, sourceOffset, type Wikilink } from "./engine/wikilinks.ts";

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

function wikiButton(link: Wikilink | undefined, original: string, source: string) {
  if (!link) return;
  const label = link.alias || link.target;
  const from = link.alias ? source.indexOf("|", link.start) + 1 : link.start + 2;
  const start = source.indexOf(label, from);
  return {
    type: "element" as const, tagName: "button",
    properties: {
      "data-target": link.target, "data-original": original,
      "data-source-block": start, "data-source-end": start + label.length,
    },
    children: [{ type: "text" as const, value: label }],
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
        const button = wikiButton(link, original, source);
        return {
          type: "link", url: "",
          data: { hName: button ? "button" : "span", hProperties: button?.properties },
          children: button?.children ?? [{ type: "text", value: original }],
        };
      }, (text, start) => ({
        ...text, data: { hName: "span", hProperties: { "data-source-caret": start } },
      }));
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

// Decoded fragments need their own source anchor. A matching literal in
// another part of the paragraph could belong to a hidden destination.
function decodedText(text: Text, start: number): Element {
  return { type: "element", tagName: "span", properties: { "data-source-caret": start }, children: [text] };
}

/** Attach source coordinates to GFM's own checkboxes. No raw HTML is parsed. */
export function enhancePreview(
  source: string, highlight?: string, links = indexLinks(source), markers?: ReadonlyMap<number, number>,
) {
  function visit(node: Element, item?: number, allowLinks = true) {
    if (node.position && /^(?:p|li|pre|h[1-6]|tr)$/.test(node.tagName)) {
      node.properties["data-source-block"] = sourceOffset(source, node.position.start.offset ?? 0);
      node.properties["data-source-end"] = sourceOffset(source, node.position.end.offset ?? source.length);
    }
    if (node.tagName === "code" || node.tagName === "pre") return;
    if (node.tagName === "a") allowLinks = false;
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
      if (child.type === "element") visit(child, item, allowLinks);
      else if (child.type === "text") {
        const parts = allowLinks && links.size && linkedText<Element>(child, source, links,
          (link, original) => wikiButton(link, original, source), decodedText);
        if (parts) node.children.splice(i, 1, ...parts);
        else if (child.position?.start.offset !== undefined) {
          const start = sourceOffset(source, child.position.start.offset);
          const end = sourceOffset(source, child.position.end.offset ?? source.length);
          if (source.slice(start, end) !== child.value) node.children[i] = decodedText(child, start);
        }
      }
    }
  }
  return (root: Root) => {
    for (const node of root.children) if (node.type === "element") visit(node);
    if (highlight) markSearchHit(root, source, highlight);
  };
}
