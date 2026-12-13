import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Reading } from "./readerHistory";
import { Search, X } from "lucide-react";
import type { AtomicNote, LatticeSemanticEngine, WorkspaceLayoutFile } from "./engine/semanticEngine";
import { excerptParts, prioritizeTitle, recentNotes, searchQuery, textMatches, type SearchMatch } from "./searchText";

export type SearchFocus = { id: string; panelLeft: number };

type Props = {
  preview: (focus: SearchFocus | null) => void;
  engine: LatticeSemanticEngine;
  findTitle: (text: string) => AtomicNote | undefined;
  notes: AtomicNote[];
  layout: WorkspaceLayoutFile;
  indexing: boolean;
  offline: boolean;
  resume?: Reading;
  pick: (note: AtomicNote, query: string) => void;
  close: () => void;
};

const pageSize = 40;

// Query text, navigation and results live only for one search session. Recent
// captures are derived from the current layout, never from a search history.
export default function SpaceSearch({ resume, engine, notes, layout, findTitle, indexing, offline, pick, close, preview }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const runNow = useRef<(() => void) | null>(null);
  const [query, setQuery] = useState(resume?.query ?? "");
  const returning = useRef(resume?.id);
  const [results, setResults] = useState<SearchMatch[] | null>(null);
  const [active, setActive] = useState(0);
  const [limit, setLimit] = useState(pageSize);
  const [failed, setFailed] = useState(false);
  const [composing, setComposing] = useState(false);
  const { text, exact } = searchQuery(query);
  const literal = exact || failed || offline || indexing;
  const submitted = useRef(false);
  const target = !exact && text ? findTitle(text) : undefined;
  const matches = useMemo<SearchMatch[] | null>(() => {
    if (composing) return null;
    if (!text) return recentNotes(notes, layout).map(note => ({ note }));
    if (literal) return prioritizeTitle(textMatches(notes, text), target);
    return results;
  }, [composing, results, literal, notes, layout, text, target]);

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
    setLimit(pageSize);
    setFailed(false);
    setResults(null);
    submitted.current = false;
    if (list.current) list.current.scrollTop = 0;
    if (!text || !notes.length || composing || exact || indexing || offline) return;
    const controller = new AbortController();
    const { signal } = controller;
    let waiting = 0;
    const run = () => {
      window.clearTimeout(timer);
      runNow.current = null;
      // A slow or unresponsive worker should never make exact text wait for
      // the full inference deadline, or open a long-forgotten Enter later.
      waiting = window.setTimeout(() => {
        submitted.current = false;
        setFailed(true);
      }, 500);
      engine.searchNotes(text, notes, signal).then(
        ranked => {
          window.clearTimeout(waiting);
          if (signal.aborted) return;
          const hits = prioritizeTitle(ranked, target);
          setFailed(false);
          if (submitted.current && hits[0] && document.activeElement === input.current) {
            pick(hits[0].note, query);
          } else setResults(hits);
        },
        () => { window.clearTimeout(waiting); if (!signal.aborted) setFailed(true); },
      );
    };
    const timer = window.setTimeout(run, 120);
    runNow.current = run;
    return () => {
      controller.abort();
      window.clearTimeout(waiting);
      window.clearTimeout(timer);
      runNow.current = null;
    };
  }, [engine, notes, text, exact, composing, indexing, offline, pick, target]);

  useLayoutEffect(() => {
    if (!returning.current || !matches) return;
    const index = matches.findIndex(hit => hit.note.id === returning.current);
    if (index >= 0) {
      setLimit(n => Math.max(n, index + 1));
      setActive(index);
    }
    if (!indexing || exact || !text) returning.current = undefined;
  }, [matches, indexing, text, exact]);

  useLayoutEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, matches]);

  const activeId = matches?.[active]?.note.id;
  useLayoutEffect(() => {
    if (!text || matches?.length === 0) {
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
  }, [activeId, matches, preview, text]);

  const hint = !notes.length ? "This Space is empty"
    : !text ? "Recent captures"
    : !matches ? "Searching…"
    : !matches.length ? (indexing && !exact ? "Indexing notes…" : "No text matches")
    : `${matches.length} ${matches.length === 1 ? "note" : "notes"}`;
  const visible = useMemo(() => matches?.slice(0, limit).map(hit => ({
    ...hit, parts: excerptParts(hit.note, text),
  })), [matches, limit, text]);

  return (
    <div className="space-search" ref={root} role="search" onKeyDown={event => {
      if (event.key !== "Tab" || composing || event.nativeEvent.isComposing) return;
      event.preventDefault();
      if (document.activeElement === input.current) root.current?.querySelector("button")?.focus();
      else input.current?.focus();
    }}>
      <div className="search-bar search-open">
        <Search size={14} />
        <input
          ref={input} autoFocus role="combobox" aria-autocomplete="list"
          aria-label="Search this Space"
          aria-expanded={Boolean(matches?.length)}
          aria-controls={matches?.length ? "semantic-results" : undefined}
          aria-activedescendant={activeId ? `match-${active}` : undefined}
          autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          placeholder="Search by word or meaning…"
          value={query}
          maxLength={2048}
          onChange={event => { returning.current = undefined; setQuery(event.target.value); }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={event => {
            if (composing || event.nativeEvent.isComposing || event.keyCode === 229) {
              event.stopPropagation();
              return;
            }
            if ((event.metaKey || event.ctrlKey) && ["f", "k"].includes(event.key.toLowerCase())) {
              event.preventDefault();
              input.current?.select();
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (event.repeat) return;
              if (matches?.[active]) pick(matches[active].note, query);
              else if (!matches) {
                submitted.current = true;
                runNow.current?.();
              }
            } else if (matches?.length && ["ArrowDown", "ArrowUp"].includes(event.key)) {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              const next = (active + step + matches.length) % matches.length;
              setLimit(n => Math.max(n, next + 1));
              setActive(next);
            }
          }}
        />
        <button aria-label="Close search" title="Close search (Esc)" onClick={close}>
          <X size={14} />
        </button>
      </div>
      {!composing && (
        <section ref={panel} className="search-results panel" aria-label="Search results">
          <div className="search-heading">
            <span role="status">{hint}</span>
            {text
              ? <span>{exact ? "Exact text" : literal ? (indexing ? "Text · indexing" : "Text only") : "Relevance"}</span>
              : <span>Use “quotes” for exact text</span>}
          </div>
          {!!visible?.length && (
            <>
              <div id="semantic-results" role="listbox" aria-label={text ? "Matching notes" : "Recent captures"}
                ref={list} onScroll={event => {
                  const el = event.currentTarget;
                  if (el.scrollHeight - el.scrollTop - el.clientHeight < 100 && limit < matches!.length) {
                    setLimit(n => n + pageSize);
                  }
                }}>
                {visible.map(({ note, score, direct, parts }, i) => (
                  <button type="button" role="option" aria-selected={i === active}
                    aria-posinset={i + 1} aria-setsize={matches!.length} id={`match-${i}`}
                    key={note.id} tabIndex={-1}
                    onPointerMove={() => { if (active !== i) setActive(i); }}
                    onMouseDown={event => event.preventDefault()} onClick={() => pick(note, query)}>
                    <span>{parts.before}{parts.match && <mark>{parts.match}</mark>}{parts.after}</span>
                    {direct && <span className="search-score">Title</span>}
                    {score !== undefined && <span className="search-score">{score.toFixed(3)}</span>}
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
