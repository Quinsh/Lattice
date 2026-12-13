import { editorText } from "./lineEndings.ts";
import { textRange } from "./textRange.ts";

// When switching a scrolled reader into source for the first time, prefer
// the visible paragraph or list item. A still-visible search hit takes
// precedence and a later toggle restores the author's own selection.
export function readingCaret(article: HTMLElement, source: string) {
  if (article.scrollTop < 1) return;
  const view = article.getBoundingClientRect();
  const mark = article.querySelector("mark")?.getBoundingClientRect();
  if (mark && mark.bottom > view.top && mark.top < view.bottom) return;
  const range = article.scrollHeight - article.clientHeight;
  if (range - article.scrollTop < 2) return editorText(source).length;
  const middle = view.top + view.height / 2;
  const block = document.elementFromPoint(view.left + view.width / 2, middle)
    ?.closest<HTMLElement>("[data-source-block]");
  const start = Number(block?.dataset.sourceBlock);
  if (block && article.contains(block) && Number.isFinite(start) && block.offsetHeight <= view.height) {
    return editorText(source.slice(0, start)).length;
  }
  // Very tall continuous blocks and plain-text fallback have no nearby
  // block boundary. Approximate progress without splitting a surrogate pair.
  const pos = Math.round(source.length * article.scrollTop / range);
  const offset = /[\uDC00-\uDFFF]/.test(source[pos]) ? pos - 1 : pos;
  return editorText(source.slice(0, offset)).length;
}

export function revealReading(field: HTMLTextAreaElement, caret?: number, query?: string, renderedStart?: number) {
  if (caret !== undefined) return centerSelection(field, caret, caret);
  if (!query) return;
  const from = renderedStart ?? 0;
  const hit = textRange(field.value.slice(from), query);
  // For a phrase interrupted by markup, leave a caret at the first word.
  // Selecting half a formatting delimiter would damage the Markdown on type.
  if (!hit && renderedStart === undefined) return;
  if (hit && (renderedStart === undefined || hit.start === 0)) {
    centerSelection(field, from + hit.start, from + hit.end);
  } else centerSelection(field, from, from);
}

function centerSelection(field: HTMLTextAreaElement, start: number, end: number) {
  field.setSelectionRange(start, end);
  if (field.scrollHeight <= field.clientHeight) return;
  // Textareas don't expose selection geometry. Measure the wrapped prefix
  // in a temporary copy without touching the editor's value or undo stack.
  const probe = field.cloneNode(false) as HTMLTextAreaElement;
  Object.assign(probe.style, {
    position: "absolute", visibility: "hidden", overflow: "hidden",
    width: field.clientWidth + "px", height: "0",
  });
  probe.value = field.value.slice(0, end);
  field.after(probe);
  const style = getComputedStyle(probe);
  const center = probe.scrollHeight - parseFloat(style.paddingBottom) - parseFloat(style.lineHeight) / 2;
  probe.remove();
  field.scrollTop = center - field.clientHeight / 2;
}
