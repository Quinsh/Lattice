import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";
import { needsPlainText } from "./markdownSafety.ts";

// Each offset is the Markdown list item's own source start, including for
// ordered lists, quoted tasks, loose paragraphs, and duplicate nested items.
const marker = /(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ \tXx])\](?=[ \t\r\n]|$)/;
export const task = new RegExp("^" + marker.source);
const laterTask = new RegExp("[\\r\\n][^\\r\\n]*" + marker.source);
export const isChecked = (marker: RegExpExecArray) => /[xX]/.test(marker[1]);

export function firstTask(source: string) {
  const match = /^(?:[ \t]*(?:\r\n?|\n))* {0,3}(?=[-*+\d])/.exec(source);
  if (!match) return;
  const at = match[0].length;
  const marker = task.exec(source.slice(at));
  return marker ? { at, checked: isChecked(marker) } : undefined;
}

// A task-first document is complete only when every actual task is checked.
// Use list item offsets, so example code and prose cannot affect the filter.
export function checklistState(markdown: string, tree?: Nodes) {
  const first = firstTask(markdown);
  if (!first || needsPlainText(markdown)) return;
  let total = 0;
  let checked = 0;
  function visit(node: Nodes) {
    if (node.type === "listItem") {
      const at = node.position?.start.offset;
      const paragraph = node.children[0];
      if (at !== undefined && paragraph?.type === "paragraph") {
        const marker = task.exec(markdown.slice(at));
        // GFM needs content after the checkbox in the same paragraph.
        if (marker && /[^ \t]/.test(markdown.slice(at + marker[0].length, paragraph.position?.end.offset))) {
          if (!total && at !== first?.at) return;
          total++;
          if (isChecked(marker)) checked++;
        }
      }
    }
    if ("children" in node) node.children.forEach(visit);
  }
  try {
    visit(tree ?? fromMarkdown(markdown));
  } catch {
    // Keep unparseable notes visible even when completed tasks are hidden.
    return;
  }
  if (total) return { completed: checked === total, checked, total, at: first.at, firstChecked: first.checked };
}

// Keep the full Markdown parse off the typing path. In source, hide the
// shortcut on a possible second task. Preview checks the actual list.
export function footerTask(markdown: string, writing: boolean) {
  const first = firstTask(markdown);
  if (!first) return;
  if (writing ? laterTask.test(markdown.slice(first.at)) : checklistState(markdown)?.total !== 1) return;
  return first;
}

export function toggleTask(source: string, at: number): string {
  if (!Number.isSafeInteger(at) || at < 0) return source;
  const marker = task.exec(source.slice(at));
  if (!marker) return source;
  const index = at + marker[0].length - 2;
  return source.slice(0, index) + (isChecked(marker) ? " " : "x") + source.slice(index + 1);
}
