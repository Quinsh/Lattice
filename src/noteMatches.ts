import type { TextRange } from "./textRange.ts";

export type FindSurface = {
  text: string;
  selectionStart?: number;
  show: (match: TextRange) => () => void;
  reset: () => void;
  dispose?: () => void;
};

// A textarea exposes offsets but no selection geometry. Use its wrapping
// rules for temporary caret measurements and inactive selection highlights.
export function textMirror(input: HTMLTextAreaElement) {
  const mirror = document.createElement("div");
  const style = getComputedStyle(input);
  mirror.setAttribute("aria-hidden", "true");
  Object.assign(mirror.style, {
    position: "absolute", visibility: "hidden", pointerEvents: "none",
    top: "0", left: "0", boxSizing: "border-box", width: input.clientWidth + "px",
    fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
    letterSpacing: style.letterSpacing, padding: style.padding,
    lineHeight: style.lineHeight, tabSize: style.tabSize, wordBreak: style.wordBreak,
    whiteSpace: "pre-wrap", overflowWrap: "anywhere",
  });
  return mirror;
}

// A single text node keeps the browser's line layout warm as Find moves
// through long Markdown. WebKit can paint a custom highlight on the next
// selectable control instead of this hidden text. Draw the measured line
// boxes here, without changing the text node or the visible textarea.
export function sourceSurface(field: HTMLTextAreaElement, remember: (hit?: TextRange) => void): FindSurface {
  const { value, selectionStart, selectionEnd, selectionDirection, scrollTop } = field;
  const mirror = textMirror(field);
  const text = document.createTextNode(value + "\u200b");
  const spots = document.createElement("div");
  let active: Range | undefined;
  const resize = new ResizeObserver(position);
  const sync = () => { mirror.scrollTop = field.scrollTop; };
  function draw() {
    if (!active) return;
    const box = mirror.getBoundingClientRect();
    const top = mirror.scrollTop - box.top;
    const left = mirror.scrollLeft - box.left;
    const lines = document.createDocumentFragment();
    for (const rect of active.getClientRects()) {
      if (!rect.width) continue;
      const mark = document.createElement("span");
      mark.className = "find-spot";
      Object.assign(mark.style, {
        top: rect.top + top + "px", left: rect.left + left + "px",
        width: rect.width + "px", height: rect.height + "px",
      });
      lines.appendChild(mark);
    }
    spots.replaceChildren(lines);
  }
  function position() {
    Object.assign(mirror.style, {
      left: field.offsetLeft + "px", top: field.offsetTop + "px",
      width: field.clientWidth + "px", height: field.clientHeight + "px",
      padding: getComputedStyle(field).padding,
    });
    sync();
    draw();
  }
  function attach() {
    if (mirror.isConnected) return;
    mirror.className = "find-mirror";
    mirror.replaceChildren(text, spots);
    field.after(mirror);
    position();
    resize.observe(field);
    field.addEventListener("scroll", sync);
  }
  return {
    text: value, selectionStart,
    reset() {
      remember();
      field.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      field.scrollTop = scrollTop;
    },
    show({ start, end }) {
      // An inactive textarea can hide its selection. Paint just the
      // background while the Find field has focus, keeping native undo.
      attach();
      remember({ start, end });
      field.setSelectionRange(start, end);
      active = document.createRange();
      active.setStart(text, start);
      active.setEnd(text, end);
      const hit = active.getBoundingClientRect();
      field.scrollTop = mirror.scrollTop + hit.top - mirror.getBoundingClientRect().top +
        (Math.min(field.clientHeight, hit.height) - field.clientHeight) / 2;
      sync();
      draw();
      return () => {
        active = undefined;
        spots.replaceChildren();
      };
    },
    dispose() {
      field.removeEventListener("scroll", sync);
      resize.disconnect();
      mirror.remove();
    },
  };
}

// Index the visible document once per visit. A match can cross emphasis,
// links and line breaks. Backlinks and interface copy belong to other notes.
export function readerSurface(article: HTMLElement, remember: (hit?: Range) => void): FindSurface {
  const parts: { at: number; node: Text }[] = [];
  let text = "";
  function visit(parent: Element) {
    if (parent.matches(".paper-backlinks, .paper-notice, svg")) return;
    if (parent.matches("br, th, td")) text += "\n";
    for (const node of parent.childNodes) {
      if (node instanceof Text) {
        if (!node.length) continue;
        parts.push({ at: text.length, node });
        text += node.data;
      } else if (node instanceof Element) visit(node);
    }
  }
  visit(article);

  function locate(offset: number) {
    let l = 0, r = parts.length;
    while (l + 1 < r) {
      const mid = (l + r) >>> 1;
      if (parts[mid].at > offset) r = mid;
      else l = mid;
    }
    return parts[l];
  }

  const { scrollTop } = article;
  return {
    text,
    reset() { remember(); article.scrollTop = scrollTop; },
    show({ start, end }) {
      const a = locate(start), b = locate(end - 1);
      const range = document.createRange();
      range.setStart(a.node, start - a.at);
      range.setEnd(b.node, end - b.at);
      remember(range);
      const view = article.getBoundingClientRect();
      const hit = range.getBoundingClientRect();
      article.scrollTop += hit.top - view.top + (Math.min(hit.height, view.height) - view.height) / 2;
      const wide = a.node.parentElement?.closest(".paper-table, pre");
      if (wide) {
        const box = wide.getBoundingClientRect();
        wide.scrollLeft += hit.left - box.left + (Math.min(hit.width, box.width) - box.width) / 2;
      }
      if (CSS.highlights && typeof Highlight === "function") {
        CSS.highlights.set("note-find", new Highlight(range));
        return () => CSS.highlights.delete("note-find");
      }
      // Older WebViews can still navigate using a standard selection.
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return () => {
        if (selection?.rangeCount && selection.getRangeAt(0) === range) selection.removeAllRanges();
      };
    },
  };
}
