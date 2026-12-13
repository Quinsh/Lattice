import { fromMarkdown, type Extension } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Nodes } from "mdast";
import { needsPlainText } from "./markdownSafety.ts";

export const checkbox = /^\[([ \tXx])\](?=[ \t\r\n]|$)/;
const item = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]{1,4}|(?:\r\n?|\n)[ \t]+)/;
const headingOrTable = /^[^\r\n]*(?:\r\n?|\n)[ \t]*(?:[=-]+[ \t]*(?:[\r\n]|$)|\||:?-+:?[ \t]*\|)/;
const laterTask = /[\r\n][^\r\n]*\[[ \tXx]\](?=[ \t\r\n]|$)/;
export const isChecked = (marker: RegExpExecArray) => /[xX]/.test(marker[1]);

function firstMarker(source: string) {
  const match = /^\uFEFF?(?:[ \t]*(?:\r\n?|\n))* {0,3}(?=[-*+\d])/.exec(source);
  if (!match) return;
  const at = match[0].length;
  const prefix = item.exec(source.slice(at));
  if (!prefix) return;
  const start = at + prefix[0].length;
  const marker = checkbox.exec(source.slice(start));
  if (marker) return { at, start, checked: isChecked(marker) };
}

export function firstTask(source: string) {
  const first = firstMarker(source);
  if (first) return { at: first.at, checked: first.checked };
}

// Record GFM's own marker before it removes the checkbox from the paragraph.
// A list item may start on an earlier line or contain a link definition.
// Parser offsets omit a leading BOM. Edits always address the original bytes.
export function taskMarkers(source: string) {
  const bom = source.startsWith("\uFEFF") ? 1 : 0;
  const markers = new Map<number, number>();
  const capture: Extension = { enter: {
    taskListCheck(token) {
      const parent = this.stack.at(-2);
      const at = parent?.type === "listItem" ? parent.position?.start.offset : undefined;
      if (at !== undefined) markers.set(at, token.start.offset + bom);
    },
  } };
  return { markers, capture };
}

// Reuse the card parser for a flat list of one-line tasks. There are no
// continuations or tables here, and the paragraph check excludes code.
function flatList(source: string, tree?: Nodes) {
  const list = tree?.type === "root" && tree.children.length === 1 ? tree.children[0] : undefined;
  if (list?.type !== "list" || source.startsWith("\uFEFF")) return;
  const markers = new Map<number, number>();
  for (const entry of list.children) {
    const paragraph = entry.children[0];
    const start = paragraph?.position?.start.offset;
    const pos = entry.position;
    if (pos?.start.offset === undefined || pos.start.line !== pos.end.line ||
        paragraph?.type !== "paragraph" || start === undefined ||
        !/^\[[ \tXx]\][ \t]+[^ \t\r\n]/.test(source.slice(start))) return;
    markers.set(pos.start.offset, start);
  }
  return markers;
}

const syntax = [gfm()];
const gfmNodes = gfmFromMarkdown();

// Keep CommonMark card text and search inputs intact. Only task-first notes
// need the same GFM grammar as Preview to decide the completed-task filter.
export function checklistState(markdown: string, tree?: Nodes) {
  const first = firstMarker(markdown);
  if (!first || needsPlainText(markdown)) return;
  let markers = flatList(markdown, tree);
  if (!markers) {
    const tasks = taskMarkers(markdown);
    try {
      fromMarkdown(markdown, { extensions: syntax, mdastExtensions: [gfmNodes, tasks.capture] });
    } catch {
      return;
    }
    markers = tasks.markers;
  }
  if (markers.values().next().value !== first.start) return;
  const total = markers.size;
  let checked = 0;
  for (const start of markers.values()) if (/[xX]/.test(markdown[start + 1])) checked++;
  return { completed: checked === total, checked, total, at: first.at, firstChecked: first.checked };
}

// Never parse Markdown on every keystroke. Offer the source shortcut only
// for an unambiguous first-line item, excluding code, headings and tables.
export function footerTask(markdown: string, writing: boolean) {
  const first = firstMarker(markdown);
  if (!first) return;
  if (writing) {
    const prefix = markdown.slice(first.at, first.start);
    const rest = markdown.slice(first.start + 3);
    if (/[\r\n\t]/.test(prefix) || !/^[ \t]+[^ \t\r\n]/.test(rest) ||
        headingOrTable.test(rest) || laterTask.test(rest)) return;
  } else if (checklistState(markdown)?.total !== 1) return;
  return { at: first.at, checked: first.checked };
}

export function toggleTask(source: string, at: number): string {
  if (!Number.isSafeInteger(at) || at < 0) return source;
  // Footer commands carry the list start. Preview supplies the exact bracket.
  const start = at + (item.exec(source.slice(at))?.[0].length ?? 0);
  const marker = checkbox.exec(source.slice(start));
  if (!marker) return source;
  return source.slice(0, start + 1) + (isChecked(marker) ? " " : "x") + source.slice(start + 2);
}
