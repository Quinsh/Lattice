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
    // A synthesized link label has its own source range. For surrounding
    // fragments without a position, never select a hidden URL or wiki target
    // merely because it matches a word in the fragment.
    const decoded = !child.position && parent.type === "element" && parent.properties["data-source-caret"];
    const label = parent.type === "element" && parent.tagName === "button" && parent.properties["data-source-block"];
    const base = typeof label === "number" ? label : sourceOffset(source, position?.start.offset ?? 0);
    const raw = source.slice(base, sourceOffset(source, position?.end.offset ?? source.length));
    let local = from;
    if (typeof label !== "number" && raw !== child.value) {
      const at = raw.indexOf(child.value);
      local = child.position ? textRange(raw, value)?.start ?? 0
        : at >= 0 && at === raw.lastIndexOf(child.value) ? at + from : 0;
    }
    // A split entity has no literal text coordinate. Keep just a caret
    // even if a one-character search could replace the start of "&amp;".
    const properties = typeof decoded === "number"
      ? { "data-source-start": decoded, "data-source-caret": decoded }
      : { "data-source-start": base + local };
    parent.children.splice(index, 1,
      { type: "text", value: child.value.slice(0, from) },
      { type: "element", tagName: "mark", properties,
        children: [{ type: "text", value }] },
      { type: "text", value: child.value.slice(to) },
    );
  }
}
