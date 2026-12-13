import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Reading } from "./readerHistory";
import { Search, X } from "lucide-react";
import { interruptedTitle, missingIdentifier } from "./engine/lexicalSearch";
import type { AtomicNote, LatticeSemanticEngine, WorkspaceLayoutFile } from "./engine/semanticEngine";
import { excerptParts, prioritizeTitle, recentNotes, searchQuery, textMatches, type SearchMatch } from "./searchText";

export type SearchFocus = { id: string; panelLeft: number; query: string };

type Props = {
  preview: (focus: SearchFocus | null) => void;
  engine: LatticeSemanticEngine;
  findTitle: (text: string) => AtomicNote | undefined;
  notes: AtomicNote[];
  layout: WorkspaceLayoutFile;
  indexing: boolean;
  offline: boolean;
  resume?: Reading;
  resultTop: React.RefObject<number>;
  pick: (note: AtomicNote, query: string) => void;
  close: () => void;
  cancel: () => void;
};

// Short lists keep their natural one- or two-line rows. A long list uses a
// known two-line height so the scrollbar and keyboard can jump straight to
// any match without laying out every result ahead of it.
const rowHeight = 52;
const blockSize = 12;
function ResultList({ matches, text, active, select, open, resultTop, restore }: {
  resultTop: Props["resultTop"];
  restore: React.RefObject<{ id: string; top: number } | undefined>;
  matches: SearchMatch[];
  text: string;
  active: number;
  select: (id: string) => void;
  open: (note: AtomicNote) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  const virtual = matches.length > 80;
  const [block, setBlock] = useState(() => Math.floor(active / blockSize));
  const [rows, setRows] = useState(() => Math.ceil(window.innerHeight / rowHeight));
  const track = useCallback(() => {
    resultTop.current = list.current!.scrollTop;
    if (virtual) setBlock(Math.floor(resultTop.current / (rowHeight * blockSize)));
  }, [resultTop, virtual]);

  useLayoutEffect(() => {
    if (!virtual) return;
    const el = list.current!;
    const observer = new ResizeObserver(() => setRows(Math.ceil(el.clientHeight / rowHeight)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [virtual]);

  useLayoutEffect(() => {
    // A temporary text result may precede the selected note. Restore once,
    // then let any later rank change bring the same note back into view.
    if (restore.current?.id === matches[active].note.id) {
      list.current!.scrollTop = restore.current.top;
      restore.current = undefined;
    }
    current.current?.scrollIntoView({ block: "nearest" });
    track();
  }, [active, matches, restore, track]);

  // Leave a block on either side for wheel scrolling. The active descendant
  // stays mounted even when the user scrolls it out of view.
  const start = virtual ? Math.max(0, (block - 1) * blockSize) : 0;
  const end = virtual ? Math.min(matches.length, (block + 2) * blockSize + rows) : matches.length;
  const extra = active < start || active >= end ? active : -1;
  const visible = useMemo(() => {
    const indices = Array.from({ length: end - start }, (_, i) => start + i);
    if (extra >= 0) indices.splice(extra < start ? 0 : indices.length, 0, extra);
    return indices.map(i => ({ ...matches[i], i, parts: excerptParts(matches[i].note, text) }));
  }, [matches, text, start, end, extra]);

  return (
    <div id="semantic-results" role="listbox" aria-label={text ? "Matching notes" : "Recent captures"}
      ref={list} onScroll={event => {
        // A scrollbar jump can land outside the mounted rows. Fill that
        // window before paint, leaving normal wheel motion asynchronous.
        const first = Math.floor(event.currentTarget.scrollTop / rowHeight);
        if (virtual && (first < start || first >= end)) flushSync(track);
        else track();
      }}
      style={virtual ? { position: "relative", overflowAnchor: "none" } : undefined}>
      {virtual && <div aria-hidden="true" style={{ height: matches.length * rowHeight }} />}
      {visible.map(({ note, score, direct, parts, i }) => (
        <button type="button" role="option" aria-selected={i === active}
          aria-posinset={i + 1} aria-setsize={matches.length} id={`match-${i}`}
          ref={i === active ? current : undefined} key={note.id} tabIndex={-1}
          style={virtual ? { position: "absolute", top: i * rowHeight, left: 0, height: rowHeight, paddingBlock: 8 } : undefined}
          onPointerMove={() => select(note.id)}
          onMouseDown={event => event.preventDefault()} onClick={() => open(note)}>
          <span>{parts.before}{parts.match && <mark>{parts.match}</mark>}{parts.after}</span>
          {direct && <span className="search-score">Title</span>}
          {score !== undefined && <span className="search-score">{score.toFixed(3)}</span>}
        </button>
      ))}
    </div>
  );
}

// Query text, navigation and results live only for one search session. Recent
// captures are derived from the current layout, never from a search history.
export default function SpaceSearch({ resume, resultTop, engine, notes, layout, findTitle, indexing, offline, pick, close, cancel, preview }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [panelHeight, setPanelHeight] = useState(0);
  const previewAfter = useRef(0);
  const runNow = useRef<(() => void) | null>(null);
  const [{ query, selected }, setSearch] = useState({ query: resume?.query ?? "", selected: resume?.id });
  const [results, setResults] = useState<SearchMatch[] | "text" | null>(null);
  const [composing, setComposing] = useState(false);
  const { text, exact } = searchQuery(query);
  const literal = exact || results === "text" || offline || indexing;
  const submitted = useRef(false);
  const restore = useRef(resume && { id: resume.id, top: resultTop.current });
  const target = !exact && text ? findTitle(text) : undefined;
  const matches = useMemo<SearchMatch[] | null>(() => {
    if (composing) return null;
    if (!text) return recentNotes(notes, layout).map(note => ({ note }));
    if (literal) {
      const hits = textMatches(notes, text, !exact);
      // Full-width characters and repeated spaces can identify a title
      // without being a literal substring. Quoted queries have no target.
      if (!target || !notes.includes(target)) return hits;
      return [{ note: target, direct: true }, ...hits.filter(hit => hit.note !== target)];
    }
    return results;
  }, [composing, results, literal, notes, layout, text, target, exact]);

  // Only an explicit choice (including Back to results) follows a note when
  // relevance replaces text order. Otherwise keep the best match at the top.
  const active = selected && matches ? Math.max(0, matches.findIndex(hit => hit.note.id === selected)) : 0;
  const suggestions = useMemo(() => !!matches?.length && !exact && !matches[0].direct &&
    missingIdentifier(text, matches[0].note), [matches, exact, text]);
  const tentative = suggestions && !selected;
  const activeId = matches?.[active]?.note.id;
  const select = useCallback((id: string) => {
    restore.current = undefined;
    setSearch(current => current.query === query && current.selected !== id
      ? { query, selected: id } : current);
  }, [query]);

  useLayoutEffect(() => () => preview(null), [preview]);

  useEffect(() => {
    function outside(event: Event) {
      if (root.current?.contains(event.target as Node)) return;
      // A filtered preview exists only while search is open. Leave it mounted
      // through the map's normal click, drag and pointer cancellation handlers.
      if (event.type === "pointerdown" && event.target instanceof Element) {
        const card = event.target.closest<HTMLElement>(".glassnote.search-focus");
        if (card?.dataset.noteId) return select(card.dataset.noteId);
      }
      close();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", outside, true);
    };
  }, [close, select]);

  useLayoutEffect(() => {
    submitted.current = false;
    if (!text || !notes.length || composing || exact) return;
    // Keep the text list interactive across the debounce and inference after
    // indexing finishes. Editing the query clears it synchronously.
    if (indexing || offline) {
      setResults("text");
      return;
    }
    setResults(previous => previous === "text" ? previous : null);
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
        setResults("text");
      }, 500);
      engine.searchNotes(text, notes, signal).then(
        ranked => {
          window.clearTimeout(waiting);
          if (signal.aborted) return;
          setResults(prioritizeTitle(ranked, target ?? interruptedTitle(text, ranked)));
        },
        () => { window.clearTimeout(waiting); if (!signal.aborted) setResults("text"); },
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
  }, [engine, notes, query, text, exact, composing, indexing, offline, target]);

  useLayoutEffect(() => {
    if (!matches || !submitted.current) return;
    submitted.current = false;
    // A Return queued during inference should not open an unseen,
    // unrelated note for a missing identifier. A visible row can still open.
    if (!literal && !tentative && activeId && (!selected || selected === activeId) && document.activeElement === input.current) {
      pick(matches[active].note, query);
    }
  }, [matches, active, activeId, selected, literal, tentative, pick, query]);

  useLayoutEffect(() => {
    const el = panel.current;
    if (!text || !activeId || !el || tentative) {
      preview(null);
      return;
    }
    const inspect = () => preview({
      id: activeId,
      query,
      panelLeft: el.getBoundingClientRect().left,
    });
    // Ranking can finish between keystrokes. Move the map once the user
    // pauses, or immediately on an explicit choice or an exact lookup.
    const show = () => {
      inspect();
      window.addEventListener("resize", inspect);
    };
    const delay = selected || literal || target ? 0 : previewAfter.current - performance.now();
    let timer = 0;
    if (delay > 0) timer = window.setTimeout(show, delay);
    else show();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", inspect);
    };
  }, [activeId, preview, query, text, selected, literal, target, tentative]);

  const hint = !notes.length ? "This Space is empty"
    : !text ? "Recent captures"
    : !matches ? "Searching…"
    : !matches.length ? (indexing && !exact ? "Indexing notes…" : "No text matches")
    : suggestions ? "No exact match"
    : `${matches.length} ${matches.length === 1 ? "note" : "notes"}`;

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
          onChange={event => {
            if (query === event.target.value) return;
            restore.current = undefined;
            // Keep the footprint, never the previous query's clickable rows.
            if (panel.current && matches) setPanelHeight(panel.current.offsetHeight);
            previewAfter.current = performance.now() + 320;
            setSearch({ query: event.target.value, selected: undefined });
            setResults(null);
          }}
          onBlur={() => { submitted.current = false; }}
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
              select(matches[next].note.id);
            }
          }}
        />
        <button aria-label="Close search" title="Close search (Esc)" onClick={cancel}>
          <X size={14} />
        </button>
      </div>
      {!composing && (
        <section ref={panel} className="search-results panel" aria-label="Search results"
          aria-busy={!matches}
          style={!matches && panelHeight ? { height: panelHeight } : undefined}
          onMouseDown={event => { if (!matches) event.preventDefault(); }}>
          <div className="search-heading">
            <span role="status">{hint}</span>
            {text
              ? <span>{exact ? "Exact text" : literal ? (indexing ? "Text · indexing" : "Text only") : suggestions ? "Ranked suggestions" : "Relevance"}</span>
              : <span>Use “quotes” for exact text</span>}
          </div>
          {!!matches?.length && (
            <>
              <ResultList key={query} matches={matches} active={active} text={text}
                select={select} open={note => pick(note, query)} resultTop={resultTop} restore={restore} />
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
