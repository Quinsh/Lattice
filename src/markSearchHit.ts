import type { Element, Root, Text } from "hast";
import { sourceOffset } from "./engine/wikilinks.ts";
import { textRange } from "./textRange.ts";

type Piece = {
  parent: Element | Root;
  child: Text;
  index: number;
  offset: number;
  position: Text["position"];
};

// A displayed "&" can be written as "&amp;". Trust a prefix or suffix
// only when the entire hit falls outside any escape or entity. A later
// literal occurrence in the same paragraph can refer to a different word.
function decodedHit(raw: string, text: string, from: number, to: number) {
  let at = from;
  if (!raw.startsWith(text.slice(0, to))) {
    if (!raw.endsWith(text.slice(from))) return { at: 0, caret: true };
    at += raw.length - text.length;
  }
  for (const token of raw.matchAll(/\\.|&#?\w+;/g)) {
    if (token.index >= at + to - from) break;
    if (token.index + token[0].length > at) return { at: Math.min(at, token.index), caret: true };
  }
  return { at, caret: false };
}

// A visible phrase may span emphasis, an alias, code or a soft line break.
// Search the rendered text first, then decorate just the participating text
// fragments. Do not replace their parent links or interactive task controls.
export function markSearchHit(root: Root, source: string, query: string) {
  const pieces: Piece[] = [];
  let rendered = "";
  function collect(parent: Root | Element, ancestor?: Text["position"]) {
    const position = parent.position ?? ancestor;
    for (const [index, child] of parent.children.entries()) {
      if (child.type === "element") {
        if (child.tagName === "br") rendered += "\n";
        else collect(child, position);
      } else if (child.type === "text") {
        pieces.push({ parent, index, child, offset: rendered.length, position: child.position ?? position });
        rendered += child.value;
      }
    }
  }
  collect(root);
  const hit = textRange(rendered, query);
  if (!hit) return;
  // Splice from the end so an earlier sibling's index cannot change.
  for (let i = pieces.length - 1; i >= 0; i--) {
    const { parent, index, child, offset, position } = pieces[i];
    if (offset >= hit.end) continue;
    if (offset + child.value.length <= hit.start) break;
    const from = Math.max(0, hit.start - offset);
    const to = Math.min(child.value.length, hit.end - offset);
    const value = child.value.slice(from, to);
    if (!value.trim()) continue;
    // Link labels and image descriptions have their own ranges. For surrounding
    // fragments without a position, never select a hidden URL or wiki target
    // merely because it matches a word in the fragment.
    const decoded = parent.type === "element" && parent.properties["data-source-caret"];
    const label = parent.type === "element" && /^(?:button|span|img)$/.test(parent.tagName)
      ? parent.properties : undefined;
    const explicit = typeof label?.["data-source-block"] === "number";
    const base = explicit ? Number(label["data-source-block"]) : sourceOffset(source, position?.start.offset ?? 0);
    const end = explicit ? Number(label["data-source-end"]) : sourceOffset(source, position?.end.offset ?? source.length);
    const raw = source.slice(base, end);
    let start = base + from, caret = false;
    if (typeof decoded === "number") {
      const point = child.position || explicit ? decodedHit(raw, child.value, from, to) : { at: 0, caret: true };
      start = decoded + point.at;
      caret = point.caret;
    } else if (!explicit && raw !== child.value) {
      const at = raw.indexOf(child.value);
      start = base + (child.position ? textRange(raw, value)?.start ?? 0
        : at >= 0 && at === raw.lastIndexOf(child.value) ? at + from : 0);
    }
    const properties = { "data-source-start": start, ...(caret && { "data-source-caret": start }) };
    parent.children.splice(index, 1,
      { type: "text", value: child.value.slice(0, from) },
      { type: "element", tagName: "mark", properties,
        children: [{ type: "text", value }] },
      { type: "text", value: child.value.slice(to) },
    );
  }
}
