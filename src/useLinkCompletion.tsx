import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { FileText } from "lucide-react";
import { linkProbe, completeLink, matchingTitles, openLinkRange, type LinkChoice, type LinkRange } from "./linkCompletion";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types";
import { textMirror } from "./noteMatches";
import { applyEdit } from "./writing";

type Menu = { range: LinkRange; matches: LinkChoice[]; active: number };

// A textarea does not expose caret geometry. Mirror just the leading text
// while a link is being completed and remove it immediately after measurement.
function caretPosition(input: HTMLTextAreaElement) {
  const metric = textMirror(input);
  const marker = document.createElement("span");
  const style = getComputedStyle(input);
  metric.textContent = input.value.slice(0, input.selectionStart);
  marker.textContent = "\u200b";
  metric.appendChild(marker);
  input.before(metric);
  const x = marker.offsetLeft - input.scrollLeft;
  const y = marker.offsetTop - input.scrollTop;
  metric.remove();
  return { x, y, line: parseFloat(style.lineHeight) || 24 };
}

function place(input: HTMLTextAreaElement, menu: HTMLElement) {
  const { x, y, line } = caretPosition(input);
  if (y < -line || y > input.clientHeight) return false;
  const below = input.clientHeight - y - line;
  const above = y > below && below < 200;
  menu.style.maxHeight = Math.max(54, (above ? y : below) - 14) + "px";
  menu.style.left = input.offsetLeft + Math.max(12, Math.min(x, input.clientWidth - menu.offsetWidth - 12)) + "px";
  menu.style.top = input.offsetTop + y + (above ? -menu.offsetHeight - 5 : line + 5) + "px";
  return true;
}

export function useLinkCompletion(
  field: RefObject<HTMLTextAreaElement | null>, notes: readonly AtomicNote[],
  layout: WorkspaceLayoutFile, ownId: string,
) {
  const [menu, setMenu] = useState<Menu>();
  const [check] = useState(linkProbe);
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = () => setMenu(undefined);

  function update(input: HTMLTextAreaElement) {
    const range = openLinkRange(input.value, input.selectionStart, input.selectionEnd, check);
    if (!range) return dismiss();
    const matches = matchingTitles(notes, layout, ownId, range.query);
    if (!matches.length) return dismiss();
    setMenu({ range, matches, active: 0 });
  }

  function choose(choice: LinkChoice) {
    const el = field.current;
    dismiss();
    if (!el || !menu || el.selectionStart !== menu.range.caret) return;
    const range = openLinkRange(el.value, el.selectionStart, el.selectionEnd, check);
    if (!range || range.query !== menu.range.query || range.from !== menu.range.from) return;
    if (applyEdit(el, completeLink(range, choice, el.value)) && el.scrollHeight > el.clientHeight) {
      // A stable ID and alias can wrap onto two new lines. Nudge the
      // viewport just enough to show the caret, leaving other views alone.
      const { y, line } = caretPosition(el);
      if (y < 0) el.scrollTop += y;
      else if (y + line > el.clientHeight) el.scrollTop += y + line - el.clientHeight;
    }
  }

  function key(event: KeyboardEvent): boolean {
    const el = field.current;
    if (!menu || !el || event.target !== el) return false;
    if (el.selectionStart !== menu.range.caret || el.selectionEnd !== menu.range.caret) {
      dismiss();
      return false;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
    const { active, matches } = menu;
    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown":
        setMenu({ ...menu, active: (active + (event.key === "ArrowUp" ? -1 : 1) + matches.length) % matches.length });
        break;
      case "Tab":
      case "Enter":
        if (!event.repeat) choose(matches[active]);
        break;
      case "Escape": dismiss(); break;
      default:
        if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) dismiss();
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  useLayoutEffect(() => {
    const el = field.current, popup = panel.current;
    if (!el || !popup || !menu) return;
    place(el, popup);
    // Native typing can scroll the field after the input event. Follow the
    // caret until it leaves the visible editing area.
    const resize = () => { if (!place(el, popup)) dismiss(); };
    window.addEventListener("resize", resize);
    el.addEventListener("scroll", resize);
    return () => {
      window.removeEventListener("resize", resize);
      el.removeEventListener("scroll", resize);
    };
  }, [menu?.range, field]);

  // Moving the highlight doesn't change the caret. Avoid measuring a second
  // copy of the document each time the user presses an arrow.
  useLayoutEffect(() => {
    if (menu) panel.current?.children[menu.active]?.scrollIntoView({ block: "nearest" });
  }, [menu]);

  const popup = menu && (
    <div className="link-completions" id="link-choices" ref={panel} role="listbox" aria-label="Link to a note">
      {menu.matches.map((choice, index) => (
        <button key={choice.id} type="button" tabIndex={-1} role="option"
          id={"link-choice-" + index} aria-selected={index === menu.active}
          onMouseDown={event => event.preventDefault()}
          onClick={() => choose(choice)}>
          <FileText size={14} aria-hidden="true" />
          <span>{choice.title}<small>{choice.detail || choice.date}</small></span>
          {index === menu.active && <kbd aria-hidden="true">↵</kbd>}
        </button>
      ))}
    </div>
  );
  return { update, key, dismiss, popup, activeId: menu && "link-choice-" + menu.active };
}
