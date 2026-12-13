import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";
import { needsPlainText } from "./markdownSafety.ts";

// Offsets use the textarea's normalized value. Paper converts edits back to
// the document's original newline convention before backing up or saving.
export type TextEdit = {
  from: number;
  to: number;
  insert: string;
  selection: [start: number, end: number];
};

function actualItem(source: string, offset: number) {
  // Check only a potential list continuation, never on ordinary typing. A
  // Markdown-looking line can be indented code, fenced code, or part of HTML.
  // Leave Enter to the platform for pathological or very long source.
  if (source.length > 128 * 1024 || needsPlainText(source)) return false;
  function visit(node: Nodes): boolean {
    const start = node.position?.start.offset;
    if (start !== undefined && start > offset) return false;
    if ((node.position?.end.offset ?? offset) < offset) return false;
    if (node.type === "listItem" && start === offset) return true;
    return "children" in node && node.children.some(visit);
  }
  try {
    return visit(fromMarkdown(source));
  } catch {
    return false;
  }
}

/** Continue a real list item only at its end. A second Return ends the list. */
export function listReturn(value: string, start: number, end: number): TextEdit | undefined {
  if (start !== end || (start < value.length && value[start] !== "\n")) return;
  // The Markdown parser ignores a leading byte order mark. Keep the
  // editor's offsets in the original value, even for an empty first item.
  const bom = value.startsWith("\uFEFF") ? 1 : 0;
  const lineStart = Math.max(bom, start ? value.lastIndexOf("\n", start - 1) + 1 : 0);
  const line = value.slice(lineStart, start);
  const match = /^((?: {0,3}>[ \t]?)*)([ \t]*)([-+*]|(\d{1,9})[.)])([ \t]+)(?:\[[ xX]\]([ \t]+|$))?(.*)$/.exec(line);
  if (!match) return;
  const [, quote, indent, marker, number, gap, checkbox, body] = match;
  const itemStart = lineStart + quote.length + indent.length;
  if (!actualItem(value.slice(bom, start) + (body.trim() ? "" : "item"), itemStart - bom)) return;
  if (!body.trim()) {
    // Preserve prior lines and the quote. Only remove this empty marker.
    const insert = quote || (lineStart > bom ? "\n" : "");
    const cursor = lineStart + insert.length;
    return { from: lineStart, to: start, insert, selection: [cursor, cursor] };
  }
  const next = number ? String(Number(number) + 1).padStart(number.length, "0") : "";
  if (next.length > 9) return;
  const bullet = number ? next + marker.at(-1) : marker;
  const insert = "\n" + quote + indent + bullet + gap + (checkbox !== undefined ? "[ ]" + checkbox : "");
  const cursor = start + insert.length;
  return { from: start, to: start, insert, selection: [cursor, cursor] };
}

export function emphasis(value: string, start: number, end: number, marker: "**" | "_"): TextEdit {
  const text = value.slice(start, end);
  const n = marker.length;
  if (text.length >= n * 2 && text.startsWith(marker) && text.endsWith(marker)) {
    return { from: start, to: end, insert: text.slice(n, -n), selection: [start, end - n * 2] };
  }
  if (start >= n && value.slice(start - n, start) === marker && value.slice(end, end + n) === marker) {
    return { from: start - n, to: end + n, insert: text, selection: [start - n, end - n] };
  }
  // Keep surrounding spaces outside the Markdown delimiters.
  const trimmed = text.trim();
  const left = trimmed ? text.indexOf(trimmed) : 0;
  const body = trimmed || text;
  const from = start + left;
  return {
    from, to: from + body.length, insert: marker + body + marker,
    selection: [from + n, from + n + body.length],
  };
}

/** Use one native editing transaction so Undo, Redo and input events still
 * work. If the host declines it, leave the selection and ordinary Enter alone. */
export function applyEdit(field: HTMLTextAreaElement, change: TextEdit): boolean {
  const { value, selectionStart, selectionEnd, selectionDirection, scrollTop } = field;
  if (field.readOnly || field !== document.activeElement) return false;
  field.setSelectionRange(change.from, change.to);
  try {
    document.execCommand(change.insert ? "insertText" : "delete", false, change.insert);
  } catch {
    // A host can decline programmatic editing.
  }
  const changed = field.value !== value;
  if (changed) field.setSelectionRange(...change.selection, selectionDirection);
  else field.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
  if (!changed || !change.insert.includes("\n")) field.scrollTop = scrollTop;
  return changed;
}
