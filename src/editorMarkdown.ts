import { markSearchHit } from "./markSearchHit.ts";
import { checkbox, isChecked, taskMarkers } from "./markdownTasks.ts";
import type { Element, Root, Text } from "hast";
import type { Link, Nodes } from "mdast";
import type {} from "remark-parse";
import type { Processor } from "unified";
import { journalTarget, linkedText, parseWikilinks, sourceOffset, type Wikilink, type WikilinkIndex } from "./engine/wikilinks.ts";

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

type Scope = { links: WikilinkIndex; noteId: string };

// Choose the actual visible text before highlighting it. Replacing a marked
// alias later in React can send Edit to a matching URL earlier in the note.
function linkDisplay(target: string, scope?: Scope) {
  if (!scope) return {};
  const note = scope.links.resolve(target);
  if (note) return note.id === scope.noteId
    ? { title: "This note", literal: true }
    : { destination: note.id };
  if (scope.links.isArchived(target)) return { title: "Linked note is archived" };
  if (journalTarget(target)) return { title: "The original scratchpad line changed or is unavailable" };
  return { title: "No unique match in this Space", literal: true };
}

function wikiElement(link: Wikilink | undefined, original: string, source: string, scope?: Scope) {
  if (!link) return;
  const { title, literal, destination } = linkDisplay(link.target, scope);
  const label = literal ? original : link.alias || link.target;
  const from = link.alias ? source.indexOf("|", link.start) + 1 : link.start + 2;
  const start = literal ? link.start : source.indexOf(label, from);
  const end = literal ? link.end : start + label.length;
  return {
    type: "element" as const, tagName: title ? "span" : "button",
    properties: {
      ...(title ? { title } : { "data-target": link.target, "data-destination": destination }),
      "data-source-block": start, "data-source-end": end,
      ...(literal && source.slice(start, end) !== label && { "data-source-caret": start }),
    },
    children: [{ type: "text" as const, value: label }],
  };
}

// GFM turns email and web addresses into links and discards the surrounding
// text offsets. Protect wiki syntax before that pass, using only targets from
// the same parser as the graph. Escaped examples stay plain text.
export function previewWikilinks(source: string, scope?: Scope) {
  const links = new Map(parseWikilinks(source).map(link => [link.start, link]));
  const render = (link: Wikilink | undefined, original: string) => wikiElement(link, original, source, scope);
  const { markers, capture } = taskMarkers(source);
  function visit(node: Nodes) {
    if (!("children" in node) || node.type === "link" || node.type === "linkReference") return;
    const children: Nodes[] = node.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child.type !== "text") { visit(child); continue; }
      if (!/@|https?:\/\/|www\./i.test(child.value)) continue;
      const parts = linkedText<Link>(child, source, links, (link, original) => {
        const element = render(link, original);
        return {
          type: "link", url: "",
          data: { hName: element?.tagName ?? "span", hProperties: element?.properties },
          children: element?.children ?? [{ type: "text", value: original }],
        };
      }, (text, start, end) => ({
        ...text, data: { hName: "span", hProperties: fragmentRange(text, start, end) },
      }));
      if (parts) children.splice(i, 1, ...parts);
    }
  }
  function beforeGfm(this: Processor) {
    const extensions = this.data().fromMarkdownExtensions ??= [];
    extensions.push(capture);
    if (source.includes("[[")) extensions.push({ transforms: [visit] });
  }
  return { beforeGfm, links, markers, render };
}

// GFM can trim spaces at a soft line break after the first pass.
function fragmentRange(text: Text, start: number, end?: number) {
  return end === undefined || /[ \t][\r\n]|[\r\n][ \t]/.test(text.value)
    ? { "data-source-caret": start }
    : { "data-source-block": start, "data-source-end": end };
}

function positionedText(text: Text, start: number, end?: number): Element {
  return { type: "element", tagName: "span", properties: fragmentRange(text, start, end), children: [text] };
}

/** Attach source coordinates to GFM's own checkboxes. No raw HTML is parsed. */
export function enhancePreview(
  source: string, highlight?: string, { links, markers, render } = previewWikilinks(source),
) {
  function visit(node: Element, item?: number, allowLinks = true) {
    if (node.position && /^(?:p|li|pre|h[1-6]|tr)$/.test(node.tagName)) {
      node.properties["data-source-block"] = sourceOffset(source, node.position.start.offset ?? 0);
      node.properties["data-source-end"] = sourceOffset(source, node.position.end.offset ?? source.length);
    }
    if (node.tagName === "code" || node.tagName === "pre") return;
    // The reader replaces an image with its alt text. Never include the
    // destination in the visible range, even if it repeats the same words.
    if (node.tagName === "img") {
      const alt = node.properties.alt;
      if (typeof alt === "string" && alt && node.position) {
        const start = sourceOffset(source, node.position.start.offset ?? 0) + 2;
        if (source.startsWith(alt + "]", start)) {
          node.properties["data-source-block"] = start;
          node.properties["data-source-end"] = start + alt.length;
        } else node.properties["data-source-caret"] = start;
        node.children = [{ type: "text", value: alt }];
      }
      return;
    }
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
        const parts = allowLinks && links.size && linkedText<Element>(child, source, links, render, positionedText);
        if (parts) node.children.splice(i, 1, ...parts);
        else if (child.position?.start.offset !== undefined) {
          const start = sourceOffset(source, child.position.start.offset);
          const end = sourceOffset(source, child.position.end.offset ?? source.length);
          if (source.slice(start, end) !== child.value) node.children[i] = positionedText(child, start);
        }
      }
    }
  }
  return (root: Root) => {
    for (const node of root.children) if (node.type === "element") visit(node);
    if (highlight) markSearchHit(root, source, highlight);
  };
}
