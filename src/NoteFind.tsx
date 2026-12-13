import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { ChevronDown, ChevronUp, Search } from "lucide-react";
import { textRanges } from "./textRange";
import type { FindSurface } from "./noteMatches";

export type FindControls = {
  focus: () => void;
  key: (event: KeyboardEvent) => boolean;
};

type Props = {
  surface: FindSurface;
  initial: string;
  remember: (text: string) => void;
  close: () => void;
  ref: Ref<FindControls>;
};

// Keep keystrokes local. Finding text must not rerender the Markdown tree,
// modify the source, add undo steps or move the document under the pointer.
export default function NoteFind({ surface, initial, remember, close, ref }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initial);
  const matches = useMemo(() => Array.from(textRanges(surface.text, query)), [surface, query]);
  const [index, setIndex] = useState(() => {
    const start = surface.selectionStart;
    return start ? Math.max(0, matches.findIndex(hit => hit.start === start)) : 0;
  });
  const current = matches[index];
  const [reveal, setReveal] = useState(0);
  function focus() {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }
  useLayoutEffect(focus, []);
  useLayoutEffect(() => surface.dispose, [surface]);
  useLayoutEffect(() => {
    if (current) return surface.show(current);
    surface.reset();
  }, [current, surface, reveal]);

  function step(back: boolean) {
    if (matches.length === 1) setReveal(n => n + 1);
    else if (matches.length) setIndex(i => (i + (back ? -1 : 1) + matches.length) % matches.length);
  }
  useImperativeHandle(ref, () => ({
    focus,
    key(event) {
      const command = event.ctrlKey || event.metaKey;
      if (event.key === "Escape") {
        event.preventDefault();
        if (!event.repeat) close();
      } else if ((event.key === "Enter" && (event.target === input.current || command || event.shiftKey))
          || (command && event.key.toLowerCase() === "g")) {
        event.preventDefault();
        step(event.shiftKey);
      } else return false;
      return true;
    },
  }));

  return (
    <div className="paper-find" role="search" aria-label="Find in note">
      <Search size={14} aria-hidden="true" />
      <input ref={input} value={query} aria-label="Find in note" placeholder="Find in note"
        autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
        onChange={event => {
          const text = event.currentTarget.value;
          setIndex(0);
          setQuery(text);
          remember(text);
        }} />
      <span role="status" aria-live="polite" aria-atomic="true">
        {matches.length ? (index + 1) + " of " + matches.length : query.trim() ? "No matches" : ""}
      </span>
      <button aria-label="Previous match" title="Previous match (⇧ Return)" disabled={!matches.length}
        onClick={() => step(true)}><ChevronUp size={15} /></button>
      <button aria-label="Next match" title="Next match (Return)" disabled={!matches.length}
        onClick={() => step(false)}><ChevronDown size={15} /></button>
      <button className="find-done" aria-label="Close find" title="Close find (Esc)" onClick={close}>Done</button>
    </div>
  );
}
