import type { Element, ElementContent, Root, Text } from "hast";
import { parseWikilinks, type Wikilink } from "./engine/wikilinks.ts";

export function editorText(source: string): string {
  return source.replace(/\r\n?/g, "\n");
}

// A textarea normalizes CRLF and CR to LF. Keep native line endings on edit,
// and return the exact original bytes when the user undoes all their changes.
export function authoredText(original: string, value: string): string {
  if (!original.includes("\r")) return value;
  if (value === editorText(original)) return original;
  const newline = original.match(/\r\n?|\n/)?.[0] ?? "\n";
  return value.replace(/\n/g, newline);
}

// Each offset is the Markdown list item's own source start, including for
// ordered lists, quoted tasks, loose paragraphs, and duplicate nested items.
const task = /^(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ Xx])\](?=\s|$)/;
export function firstTask(source: string) {
  const match = /^(?:[ \t]*\r?\n)* {0,3}(?=[-*+])/.exec(source);
  if (!match) return;
  const at = match[0].length;
  const marker = task.exec(source.slice(at));
  return marker ? { at, checked: marker[1] !== " " } : undefined;
}

export function toggleTask(source: string, at: number): string {
  if (!Number.isSafeInteger(at) || at < 0) return source;
  const marker = task.exec(source.slice(at));
  if (!marker) return source;
  const index = at + marker[0].length - 2;
  return source.slice(0, index) + (marker[1] === " " ? "x" : " ") + source.slice(index + 1);
}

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

function linkedText(node: Text, source: string, links: Map<number, Wikilink>): ElementContent[] | undefined {
  const start = node.position?.start.offset;
  if (start === undefined || !node.value.includes("[[")) return;
  const raw = source.slice(start, node.position?.end.offset);
  // The Markdown parser decodes escapes and entities. Match occurrences in
  // order, but only make the shared resolver's exact source offsets clickable.
  const pattern = /\[\[[^\[\]\r\n]+\]\]/g;
  const original = Array.from(raw.matchAll(pattern));
  const rendered = Array.from(node.value.matchAll(pattern));
  if (original.length !== rendered.length) return;
  const parts: ElementContent[] = [];
  let cursor = 0;
  rendered.forEach((match, i) => {
    const link = links.get(start + original[i].index);
    if (!link) return;
    if (cursor < match.index) {
      parts.push({ type: "text", value: node.value.slice(cursor, match.index) });
    }
    parts.push({
      type: "element", tagName: "button",
      properties: { "data-target": link.target, "data-original": match[0] },
      children: [{ type: "text", value: link.alias || link.target }],
    });
    cursor = match.index + match[0].length;
  });
  if (!cursor) return;
  if (cursor < node.value.length) parts.push({ type: "text", value: node.value.slice(cursor) });
  return parts;
}

/** Attach source coordinates to GFM's own checkboxes. No raw HTML is parsed. */
export function enhancePreview(source: string) {
  const links = new Map(parseWikilinks(source).map(link => [link.start, link]));
  function visit(node: Element, item?: number) {
    if (node.tagName === "code" || node.tagName === "pre" || node.tagName === "a") return;
    if (node.tagName === "li") item = node.position?.start.offset;
    if (node.tagName === "input" && node.properties.type === "checkbox" && item !== undefined) {
      const marker = task.exec(source.slice(item));
      if (marker && node.properties.checked === (marker[1] !== " ")) {
        node.properties["data-item"] = item;
        node.properties["aria-label"] = source.slice(item + marker[0].length, item + 140)
          .split(/[\r\n]/, 1)[0].trim() || "Task";
      }
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child.type === "element") visit(child, item);
      else if (links.size && child.type === "text") {
        const parts = linkedText(child, source, links);
        if (parts) node.children.splice(i, 1, ...parts);
      }
    }
  }
  return (root: Root) => {
    for (const node of root.children) if (node.type === "element") visit(node);
  };
}
