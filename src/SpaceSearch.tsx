import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import type { AtomicNote, LatticeSemanticEngine } from "./engine/semanticEngine";
import { excerpt } from "./storage";

export type SearchFocus = { id: string; panelLeft: number };

type Props = {
  preview: (focus: SearchFocus | null) => void;
  engine: LatticeSemanticEngine;
  notes: AtomicNote[] | null;
  pick: (note: AtomicNote) => void;
  close: () => void;
};

type Match = { note: AtomicNote; score: number };

// Mounted only for one search session. Neither the query nor the results
// enter Workspace state. Only the inspected note ID and panel bounds leave here.
export default function SpaceSearch({ engine, notes, pick, close, preview }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const runNow = useRef<(() => void) | null>(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [active, setActive] = useState(0);
  const [failed, setFailed] = useState(false);
  const [composing, setComposing] = useState(false);
  const text = query.trim();

  useLayoutEffect(() => () => preview(null), [preview]);

  useEffect(() => {
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) close();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", outside, true);
    };
  }, [close]);

  useLayoutEffect(() => {
    setActive(0);
    setFailed(false);
    setMatches(null);
    if (!text || !notes?.length || composing) return;
    const controller = new AbortController();
    const { signal } = controller;
    const run = () => {
      window.clearTimeout(timer);
      runNow.current = null;
      engine.searchNotes(text, notes, signal).then(
        (results) => { if (!signal.aborted) setMatches(results); },
        () => { if (!signal.aborted) setFailed(true); },
      );
    };
    const timer = window.setTimeout(run, 240);
    runNow.current = run;
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      runNow.current = null;
    };
  }, [engine, notes, text, composing]);

  useLayoutEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, matches]);

  const activeId = matches?.[active]?.note.id;
  useLayoutEffect(() => {
    // Keep the current framing while the next query is being computed.
    if (!text || failed || matches?.length === 0) {
      preview(null);
      return;
    }
    const el = panel.current;
    if (!activeId || !el) return;
    const inspect = () => preview({
      id: activeId,
      panelLeft: el.getBoundingClientRect().left,
    });
    inspect();
    window.addEventListener("resize", inspect);
    return () => window.removeEventListener("resize", inspect);
  }, [activeId, failed, matches, preview, text]);

  const hint = !notes ? "Indexing notes…"
    : !notes.length ? "This Space is empty"
    : failed ? "Search unavailable. Try again."
    : !matches ? "Searching…"
    : !matches.length ? "No matches"
    : "";

  return (
    <div className="space-search" ref={root} role="search">
      <div className="search-bar search-open">
        <Search size={14} />
        <input
          ref={input}
          autoFocus
          role="combobox"
          aria-autocomplete="list"
          aria-label="Search this Space"
          aria-expanded={Boolean(matches?.length)}
          aria-controls={matches?.length ? "semantic-results" : undefined}
          aria-activedescendant={matches?.length ? `match-${active}` : undefined}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="Search by meaning…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if ((event.metaKey || event.ctrlKey) && ["f", "k"].includes(event.key.toLowerCase())) {
              event.preventDefault();
              input.current?.select();
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (event.repeat) return;
              if (matches?.[active]) pick(matches[active].note);
              else runNow.current?.();
            } else if (matches?.length && ["ArrowDown", "ArrowUp"].includes(event.key)) {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((i) => (i + step + matches.length) % matches.length);
            }
          }}
        />
        <button aria-label="Close search" title="Close search (Esc)" onClick={close}>
          <X size={14} />
        </button>
      </div>
      {text && (
        <section ref={panel} className="search-results panel" aria-label="Semantic matches">
          <div className="search-heading">
            <span role="status">{hint || `${matches!.length} ${matches!.length === 1 ? "note" : "notes"}`}</span>
            <span title="Cosine similarity from −1 to 1. Higher scores mean closer matches.">
              Similarity
            </span>
          </div>
          {!!matches?.length && (
            <>
              <div id="semantic-results" role="listbox" aria-label="Notes by similarity" ref={list}>
                {matches.map(({ note, score }, i) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={i === active}
                    id={`match-${i}`}
                    key={note.id}
                    tabIndex={-1}
                    onPointerMove={() => { if (active !== i) setActive(i); }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pick(note)}
                  >
                    <span>{excerpt(note.text)}</span>
                    <span className="search-score">{score.toFixed(3)}</span>
                  </button>
                ))}
              </div>
              <div className="search-help">
                <span>↑ ↓ Navigate</span><span>↵ Open</span><span>Esc Close</span>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
