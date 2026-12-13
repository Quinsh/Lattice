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

// Only parse on a possible list continuation or ambiguous delimiter. In
// pathological documents, leave the key or the existing marker alone.
function markdownAt(source: string, offset: number, kind: "item" | "delimiter") {
  if (source.length > 128 * 1024 || needsPlainText(source)) return kind === "delimiter";
  function visit(node: Nodes): boolean {
    const start = node.position?.start.offset;
    if (start !== undefined && start > offset) return false;
    if ((node.position?.end.offset ?? offset) < offset) return false;
    if (kind === "item" && node.type === "listItem" && start === offset) return true;
    if (kind === "delimiter" && (node.type === "strong" || node.type === "emphasis")) {
      if (start === offset - 1 || node.position?.end.offset === offset + 1) return true;
    }
    return "children" in node && node.children.some(visit);
  }
  try {
    return visit(fromMarkdown(source));
  } catch {
    return kind === "delimiter";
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
  if (!markdownAt(value.slice(bom, start) + (body.trim() ? "" : "item"), itemStart - bom, "item")) return;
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

// The Markdown tokenizer checks adjacent UTF-16 units. A surrogate next to
// the delimiter (including an emoji) also prevents underscore emphasis.
function touchesWord(value: string, start: number, end: number) {
  const word = /[\p{L}\p{M}\p{N}\p{Cs}\p{Cf}]/u;
  return word.test(value.charAt(start - 1)) || word.test(value.charAt(end));
}

export function emphasis(value: string, start: number, end: number, marker: "**" | "_"): TextEdit {
  const text = value.slice(start, end);
  if (start === end && marker === "_" && /^(?:\*\*|__)$/.test(value.slice(start - 1, start + 1))) {
    // Distinguish an empty italic pair from the two halves of a bold
    // delimiter. A shortcut in the middle of a delimiter must not erase it.
    const bom = value.startsWith("\uFEFF") ? 1 : 0;
    if (markdownAt(value.slice(bom), start - bom, "delimiter")) {
      return { from: start, to: start, insert: "", selection: [start, start] };
    }
  }
  // Accept both italic spellings. A double run is bold. A triple run
  // contains one layer of each, so removing italics leaves two stars.
  function wrapped(from: number, to: number, token: string) {
    if (from < 0 || to > value.length || to - from < 2 * token.length ||
        !value.startsWith(token, from) || !value.endsWith(token, to)) return false;
    if (token === "**" || (start === end && to - from === 2)) return true;
    if (token === "_" && touchesWord(value, from, to)) return false;
    const doubles = (at: number) => value[at] === token && value[at + 1] === token &&
      value[at - 1] !== token && value[at + 2] !== token;
    return !(doubles(from) || doubles(from - 1) || doubles(to - 2) || doubles(to - 1));
  }
  for (const token of marker === "_" ? ["_", "*"] : ["**"]) {
    const n = token.length;
    if (wrapped(start, end, token)) {
      return { from: start, to: end, insert: text.slice(n, -n), selection: [start, end - n * 2] };
    }
    if (wrapped(start - n, end + n, token)) {
      return { from: start - n, to: end + n, insert: text, selection: [start - n, end - n] };
    }
  }
  // Keep surrounding spaces outside the Markdown delimiters.
  const trimmed = text.trim();
  const left = trimmed ? text.indexOf(trimmed) : 0;
  const body = trimmed || text;
  const from = start + left, to = from + body.length;
  const adjacent = value.charAt(from - 1) + value.charAt(to);
  const token = marker === "_" && (touchesWord(value, from, to) || /[*_]/.test(adjacent)) ? "*" : marker;
  return {
    from, to, insert: token + body + token,
    selection: [from + token.length, to + token.length],
  };
}

/** Use one native editing transaction so Undo, Redo and input events still
 * work. If the host declines it, leave the selection and ordinary Enter alone. */
export function applyEdit(field: HTMLTextAreaElement, change: TextEdit): boolean {
  if (change.from === change.to && !change.insert) return false;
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
