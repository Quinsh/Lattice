import type { Element, Root, Text } from "hast";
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
    // Synthesized link labels or decoded escapes may only have the parent
    // block's position. Use its source as a bounded fallback for the caret.
    const base = position?.start.offset ?? 0;
    const raw = source.slice(base, position?.end.offset);
    const local = raw === child.value ? from : textRange(raw, value)?.start ?? 0;
    parent.children.splice(index, 1,
      { type: "text", value: child.value.slice(0, from) },
      { type: "element", tagName: "mark", properties: { "data-source-start": base + local },
        children: [{ type: "text", value }] },
      { type: "text", value: child.value.slice(to) },
    );
  }
}
