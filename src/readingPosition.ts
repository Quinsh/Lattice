import { editorText } from "./lineEndings.ts";
import { textRange, type TextRange } from "./textRange.ts";

// When switching a scrolled reader into source for the first time, prefer
// the visible paragraph or list item. A still-visible search hit takes
// precedence and a later toggle restores the author's own selection.
export function readingCaret(article: HTMLElement, source: string) {
  const highlight = article.querySelector("mark");
  const view = article.getBoundingClientRect();
  const mark = highlight?.getBoundingClientRect();
  if (article.scrollTop < 1 || (mark && mark.bottom > view.top && mark.top < view.bottom)) {
    const offset = highlight?.dataset.sourceCaret;
    return offset === undefined ? undefined : editorText(source.slice(0, Number(offset))).length;
  }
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

export function centerSelection(field: HTMLTextAreaElement, start: number, end: number) {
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

// A Preview match may be occurrence 17, after invisible URLs and markers.
// Map only a uniquely located text node back into its own source block.
// Across formatting or decoded entities a caret is safer than a selection.
export function sourceMatch(article: HTMLElement, source: string, range: Range): TextRange {
  const node = range.startContainer;
  const block = node.parentElement?.closest<HTMLElement>("[data-source-block]");
  const view = article.getBoundingClientRect();
  const hit = range.getBoundingClientRect();
  if (!article.contains(node) || hit.bottom <= view.top || hit.top >= view.bottom) {
    const start = readingCaret(article, source) ?? 0;
    return { start, end: start };
  }
  const decoded = node.parentElement?.closest<HTMLElement>("[data-source-caret]");
  if (decoded) {
    const start = editorText(source.slice(0, Number(decoded.dataset.sourceCaret))).length;
    return { start, end: start };
  }
  const from = Number(block?.dataset.sourceBlock ?? 0);
  const to = Number(block?.dataset.sourceEnd ?? source.length);
  const base = editorText(source.slice(0, from)).length;
  const raw = editorText(source.slice(from, to));
  if (node instanceof Text) {
    const text = editorText(node.data);
    const at = raw.indexOf(text);
    if (at >= 0 && at === raw.lastIndexOf(text)) {
      const offset = (i: number) => base + at + editorText(node.data.slice(0, i)).length;
      const start = offset(range.startOffset);
      return { start, end: range.endContainer === node ? offset(range.endOffset) : start };
    }
  }
  return { start: base, end: base };
}

// Markdown positions refer to raw file offsets. A textarea counts CRLF as
// one character. Convert only on a mode switch after a successful Find.
export function revealSourceMatch(article: HTMLElement, source: string, hit: TextRange) {
  let offset = hit.start;
  for (const end of source.matchAll(/\r\n/g)) {
    if (end.index >= offset) break;
    offset++;
  }
  let block: HTMLElement | undefined;
  for (const item of article.querySelectorAll<HTMLElement>("[data-source-block]")) {
    if (Number(item.dataset.sourceBlock) > offset) break;
    if (Number(item.dataset.sourceEnd) > offset) block = item;
  }
  block ??= article.querySelector<HTMLElement>(".paper-plain") ?? undefined;
  if (!block) return false;
  block.scrollIntoView({block: "center", inline: "nearest"});
  if (block.offsetHeight <= article.clientHeight) return true;

  // A single paragraph or code sample can be taller than the whole window.
  const start = Number(block.dataset.sourceBlock ?? 0);
  const end = Number(block.dataset.sourceEnd ?? source.length);
  const pos = editorText(source.slice(start, offset)).length;
  const raw = editorText(source.slice(start, end));
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent;
    if (!value) continue;
    const at = raw.indexOf(value);
    if (at < 0 || at > pos || pos >= at + value.length || at !== raw.lastIndexOf(value)) continue;
    const range = document.createRange();
    range.setStart(node, pos - at);
    range.setEnd(node, Math.min(value.length, pos - at + hit.end - hit.start));
    const rect = range.getBoundingClientRect();
    article.scrollTop += rect.top - article.getBoundingClientRect().top + (rect.height - article.clientHeight) / 2;
    return true;
  }
  // Hidden syntax has no rendered coordinate. Stay in its containing block.
  const box = block.getBoundingClientRect();
  article.scrollTop += box.top - article.getBoundingClientRect().top +
    box.height * (offset - start) / Math.max(1, end - start) - article.clientHeight / 2;
  return true;
}
