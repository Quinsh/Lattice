import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Paper from "./Paper";
import { createRoot } from "react-dom/client";
import { Ellipsis, ChevronLeft, ChevronRight, X } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Graph } from "./Map";
import {
  type TopicCluster,
  MockSemanticEngine,
  type AtomicNote,
  type SemanticEdge,
} from "./engine/semanticEngine";
import { day, seed, parse, load, save, excerpt, type Files } from "./storage";
import "./style.css";
const engine = new MockSemanticEngine(),
  today = day(),
  fmt = (d: string, options: Intl.DateTimeFormatOptions) =>
    new Date(d + "T12:00").toLocaleDateString("en-US", options);
function App() {
  const [files, setFiles] = useState<Files>({}),
    [date, setDate] = useState(today),
    [dir, setDir] = useState(localStorage.getItem("lattice-dir") || ""),
    [status, setStatus] = useState("Loading"),
    [ready, setReady] = useState(false),
    [mode, setMode] = useState("2D"),
    [grid, setGrid] = useState(false),
    [stars, setStars] = useState(true),
    [pop, setPop] = useState(""),
    [query, setQuery] = useState(""),
    [tasks, setTasks] = useState(true),
    [notes, setNotes] = useState(true),
    [completed, setCompleted] = useState(true),
    [range, setRange] = useState(-1),
    [zoom, setZoom] = useState(1),
    [reset, setReset] = useState(0),
    [selected, setSelected] = useState(""),
    [focus, setFocus] = useState<{ id: string; seq: number } | null>(null),
    [graph, setGraph] = useState<{
      nodes: AtomicNote[];
      edges: SemanticEdge[];
      clusters: TopicCluster[];
    }>({ nodes: [], edges: [], clusters: [] });
  const [overview, setOverview] = useState(false);
  const queue = useRef(Promise.resolve());
  const all = useMemo(() => parse(files), [files]);
  const activeNote = all.find((n) => n.id === selected);
  const days = [...new Set(Object.keys(files).map((key) => key.slice(0, 10)))]
    .sort()
    .reverse();
  useEffect(() => {
    let active = true;
    setReady(false);
    (async () => {
      let f = await load(dir);
      if (
        !Object.keys(f).length &&
        !dir &&
        !localStorage.getItem("lattice-seeded")
      ) {
        f = seed();
        for (const [d, b] of Object.entries(f)) await save(dir, d, b);
        localStorage.setItem("lattice-seeded", "1");
      }
      if (active) {
        setFiles(f);
        setReady(true);
        setStatus("Saved locally");
      }
    })().catch((e) => setStatus(String(e)));
    return () => {
      active = false;
    };
  }, [dir]);
  useEffect(() => {
    let active = true;
    engine.processNotes(all).then((g) => active && setGraph(g));
    return () => {
      active = false;
    };
  }, [all]);
  const newNote = useCallback(() => {
    if (!ready) return;
    setSelected(date + "@" + crypto.randomUUID());
    setPop("editor");
  }, [date, ready]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        pop === "editor" || e.defaultPrevented || e.isComposing || e.keyCode === 229
      ) return;
      if (
        e.key === "Enter" && !pop && !e.repeat &&
        !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey &&
        !(e.target instanceof HTMLElement && (
          e.target.isContentEditable ||
          e.target.closest("button, a[href], input, textarea, select")
        ))
      ) {
        e.preventDefault();
        newNote();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setPop((v) => (v === "search" ? "" : "search"));
      }
      if (e.key === "Escape") {
        setPop("");
        setQuery("");
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [newNote, pop]);
  const filtered = useMemo(
    () =>
      graph.nodes.filter(
        (n) =>
          (n.isTask ? tasks : notes) &&
          (completed || !n.isCompleted) &&
          (range === -1
            ? mode === "2D" || n.date === date
            : !range || n.date >= day(1 - range)),
      ),
    [graph, date, mode, tasks, notes, completed, range],
  );
  const edges = useMemo(() => {
    const ids = new Set(filtered.map((n) => n.id));
    return graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  }, [graph, filtered]);
  async function write(id: string, value: string) {
    const writing = queue.current.then(() => save(dir, id, value));
    // A failed save can be retried without blocking later writes.
    queue.current = writing.catch(() => {});
    await writing;
    setFiles((f) => ({ ...f, [id]: value }));
  }
  function go(d: string) {
    setOverview(false);
    setDate(d);
    setReset((v) => v + 1);
    setFocus(null);
    setPop("");
  }
  function stepDate(direction: number) {
    if (!overview) {
      go(day(direction, new Date(date + "T12:00:00")));
      return;
    }
    const target = new Date(date + "T12:00:00"),
      number = target.getDate();
    target.setDate(1);
    target.setMonth(target.getMonth() + direction);
    const end = new Date(
      target.getFullYear(),
      target.getMonth() + 1,
      0,
    ).getDate();
    target.setDate(Math.min(number, end));
    setDate(day(0, target));
    setPop("");
    setFocus(null);
    setReset((v) => v + 1);
  }
  function light(id: string) {
    setSelected(id);
    setFocus({ id, seq: performance.now() });
  }
  function pick(n: AtomicNote) {
    if (!ready) return;
    go(n.date);
    setPop("editor");
    light(n.id);
    setQuery("");
  }
  const searchResults = graph.nodes.filter((n) =>
    n.text.toLowerCase().includes(query.toLowerCase()),
  );
  const toggle = (s: string) => setPop(pop === s ? "" : s);
  async function folder() {
    if (isTauri()) {
      const path = await open({ directory: true });
      if (path) {
        await queue.current;
        localStorage.setItem("lattice-dir", path);
        setDir(path);
      }
    } else setPop("folder");
  }
  return (
    <main>
      <div className="shell">
        <header
          data-tauri-drag-region
          className={mode === "2D" ? "calendar-header" : undefined}
        >
          {mode === "2D" && (
            <button
              className="previous-day"
              aria-label={overview ? "Previous month" : "Previous day"}
              title={overview ? "Previous month" : "Previous day"}
              onClick={() => stepDate(-1)}
            >
              <ChevronLeft size={15} />
            </button>
          )}
          <button
            className="datebutton"
            onClick={() => toggle("history")}
            title="Choose date"
          >
            {fmt(
              date,
              mode === "2D" && overview
                ? { month: "long", year: "numeric" }
                : {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  },
            )}
          </button>
          {mode === "2D" && (
            <button
              className="next-day"
              aria-label={overview ? "Next month" : "Next day"}
              title={overview ? "Next month" : "Next day"}
              onClick={() => stepDate(1)}
            >
              <ChevronRight size={15} />
            </button>
          )}
          {mode === "2D" && (
            <button
              className="plane-toggle"
              aria-pressed={overview}
              onClick={() => {
                setPop("");
                setFocus(null);
                setOverview((v) => !v);
              }}
            >
              {overview ? "Day" : "Month"}
            </button>
          )}
          <button
            title="Workspace options"
            aria-label="Workspace options"
            aria-expanded={pop === "options"}
            className="more"
            onClick={() => toggle("options")}
          >
            <Ellipsis size={18} />
          </button>
        </header>
        <div className="workspace">
          <section className="space">
            <div className="maparea">
              <Graph
                clusters={graph.clusters}
                nodes={filtered}
                edges={edges}
                selected={pop === "editor" || pop === "search" ? selected : ""}
                focus={focus}
                mode={mode}
                date={date}
                overview={overview}
                visit={go}
                grid={grid}
                stars={stars}
                zoom={zoom}
                reset={reset}
                pick={pick}
              />
              {pop === "options" && (
                <>
                  <button
                    className="dismiss"
                    title="Dismiss options"
                    onClick={() => setPop("")}
                  />
                  <div className="filter panel">
                    <button onClick={newNote}>New Markdown note</button>
                    <button onClick={() => setPop("search")}>
                      Search notes <kbd>⌘ K</kbd>
                    </button>
                    <button onClick={folder}>Choose notes folder…</button>
                    <label>
                      View
                      <select
                        aria-label="View"
                        value={mode}
                        onChange={(e) => {
                          setMode(e.target.value);
                          setPop("");
                        }}
                      >
                        <option>2D</option>
                        <option>3D</option>
                      </select>
                    </label>
                    <button
                      onClick={() => {
                        setZoom(1);
                        setReset(reset + 1);
                        setFocus(null);
                        setPop("");
                      }}
                    >
                      Fit map
                    </button>
                    {[
                      ["Tasks", tasks, setTasks],
                      ["Notes", notes, setNotes],
                      ["Completed tasks", completed, setCompleted],
                      ["Starfield", stars, setStars],
                      ["Lattice", grid, setGrid],
                    ].map(([l, v, fn]) => (
                      <label key={String(l)}>
                        <input
                          type="checkbox"
                          checked={Boolean(v)}
                          onChange={() => (fn as (b: boolean) => void)(!v)}
                        />
                        {String(l)}
                      </label>
                    ))}
                    <select
                      aria-label="Date range"
                      value={mode === "2D" && range === 0 ? -1 : range}
                      onChange={(e) => setRange(+e.target.value)}
                    >
                      <option value="-1">
                        {mode === "2D" ? "All dates" : "Selected day"}
                      </option>
                      {mode === "3D" && <option value="0">All time</option>}
                      <option value="7">Last 7 days</option>
                      <option value="30">Last 30 days</option>
                    </select>
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
        <button
          className="capture capture-action"
          disabled={!ready}
          onClick={newNote}
          aria-label="Write a note"
          aria-keyshortcuts="Enter"
        >
          Write a note… <kbd aria-hidden="true">Enter</kbd>
        </button>
        {pop === "editor" && (
          <Paper
            key={selected}
            date={date}
            markdown={activeNote?.markdown ?? ""}
            isNew={!activeNote}
            save={(value) => write(selected, value)}
            close={setPop}
          />
        )}
        {status !== "Saved locally" && (
          <div className="savefeedback" role="status">
            {status}
          </div>
        )}
      </div>
      {["history", "search", "folder"].includes(pop) && (
        <div className="overlay" onClick={() => setPop("")}>
          <div className="modal panel" onClick={(e) => e.stopPropagation()}>
            <div className="modalhead">
              <b>
                {pop === "search"
                  ? "Search notes"
                  : pop === "history"
                    ? "Daily history"
                    : "Local workspace"}
              </b>
              <button title="Close" onClick={() => setPop("")}>
                <X size={16} />
              </button>
            </div>
            {pop === "search" ? (
              <>
                <input
                  autoFocus
                  placeholder="Find a thought…"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    const best = graph.nodes.find((n) =>
                      n.text
                        .toLowerCase()
                        .includes(e.target.value.toLowerCase()),
                    );
                    if (best) light(best.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && searchResults[0]) {
                      e.preventDefault();
                      pick(searchResults[0]);
                    }
                  }}
                />
                {searchResults.slice(0, 12).map((n) => (
                  <button className="result" key={n.id} onClick={() => pick(n)}>
                    {excerpt(n.text)}
                    <small>{n.date}</small>
                  </button>
                ))}
                {!searchResults.length && <p>No matching notes</p>}
              </>
            ) : pop === "history" ? (
              <>
                <button className="result" onClick={() => go(today)}>
                  Today
                </button>
                <input
                  aria-label="Choose a day"
                  type="date"
                  value={date}
                  onChange={(e) => e.target.value && go(e.target.value)}
                />
                {days.map((d) => (
                  <button className="result" key={d} onClick={() => go(d)}>
                    {d} <ChevronRight size={14} />
                  </button>
                ))}
              </>
            ) : (
              <p>
                Browser preview saves notes on this device. Open the desktop app
                to select your Markdown folder.
              </p>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
if (isTauri()) document.documentElement.classList.add("native");
createRoot(document.getElementById("root")!).render(<App />);
