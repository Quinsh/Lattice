import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Paper from "./Paper";
import { createRoot } from "react-dom/client";
import {
  Ellipsis,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Graph } from "./Map";
import {
  type TopicCluster,
  LatticeSemanticEngine,
  type AtomicNote,
  type AutoPlaceRequest,
  type PhysicsSpacingSettings,
  type SemanticEdge,
  type WorkspaceLayoutFile,
} from "./engine/semanticEngine";
import {
  clearSemanticCache,
  emptyLayout,
  ensureCaptureOrders,
  loadLayout,
  loadSemanticCache,
  pinNote,
  pinNotesBatch,
  saveLayout,
  saveSemanticCache,
  unpinNote,
} from "./layoutStore";
import { day, seed, parse, load, save, excerpt, type Files } from "./storage";
import "./style.css";

const PHYSICS_SETTINGS_KEY = "lattice-physics-settings";

function clampDistance(value: unknown, fallback = 1): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(2.5, Math.max(0.5, Math.round(value * 20) / 20));
}

function loadPhysicsSettings(): PhysicsSpacingSettings {
  try {
    const raw = localStorage.getItem(PHYSICS_SETTINGS_KEY);
    if (!raw) return { nodeDistance: 1, kingDistance: 1 };
    const parsed = JSON.parse(raw) as Partial<PhysicsSpacingSettings>;
    return {
      nodeDistance: clampDistance(parsed.nodeDistance, 1),
      kingDistance: clampDistance(parsed.kingDistance, 1),
    };
  } catch {
    return { nodeDistance: 1, kingDistance: 1 };
  }
}

const engine = new LatticeSemanticEngine({
    modelId: "Xenova/all-MiniLM-L6-v2",
    maxNominationsPerNote: 3,
    enableContextRules: true,
    enableCrossDayLinks: false,
  }),
  today = day(),
  fmt = (d: string, options: Intl.DateTimeFormatOptions) =>
    new Date(d + "T12:00").toLocaleDateString("en-US", options);

function App() {
  const [files, setFiles] = useState<Files>({}),
    [layout, setLayout] = useState<WorkspaceLayoutFile>(emptyLayout),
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
    [engineInfo, setEngineInfo] = useState(() => engine.getStatus()),
    [autoPlacing, setAutoPlacing] = useState(false),
    [autoPlaceRequest, setAutoPlaceRequest] = useState<AutoPlaceRequest | null>(
      null,
    ),
    [spacing, setSpacing] = useState<PhysicsSpacingSettings>(loadPhysicsSettings),
    [graph, setGraph] = useState<{
      nodes: AtomicNote[];
      edges: SemanticEdge[];
      clusters: TopicCluster[];
    }>({ nodes: [], edges: [], clusters: [] });
  const [overview, setOverview] = useState(false);
  const queue = useRef(Promise.resolve());
  const layoutQueue = useRef(Promise.resolve());
  const cacheQueue = useRef(Promise.resolve());
  const kingRebalanceTimerRef = useRef<number>(0);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  useEffect(() => {
    engine.setSpacing(spacing);
    try {
      localStorage.setItem(PHYSICS_SETTINGS_KEY, JSON.stringify(spacing));
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  }, [spacing]);

  useEffect(() => {
    return () => clearTimeout(kingRebalanceTimerRef.current);
  }, []);

  const all = useMemo(() => parse(files), [files]);
  const allRef = useRef(all);
  allRef.current = all;

  const activeNote = all.find((n) => n.id === selected);
  const activeGraphNote = graph.nodes.find((n) => n.id === selected);
  const days = [...new Set(Object.keys(files).map((key) => key.slice(0, 10)))]
    .sort()
    .reverse();

  const persistLayoutAsync = useCallback(
    (nextLayout: WorkspaceLayoutFile) => {
      const targetDir = dir;
      const writing = layoutQueue.current.then(() =>
        saveLayout(targetDir, nextLayout),
      );
      layoutQueue.current = writing.catch(() => {});
    },
    [dir],
  );

  const persistCacheAsync = useCallback(() => {
    const targetDir = dir;
    const snapshot = engine.exportCache();
    const writing = cacheQueue.current.then(() =>
      saveSemanticCache(targetDir, snapshot),
    );
    cacheQueue.current = writing.catch(() => {});
  }, [dir]);

  useEffect(() => {
    let active = true;
    setReady(false);
    (async () => {
      let [f, loadedLayout, loadedCache] = await Promise.all([
        load(dir),
        loadLayout(dir),
        loadSemanticCache(dir),
      ]);
      if (
        !Object.keys(f).length &&
        !dir &&
        !localStorage.getItem("lattice-seeded")
      ) {
        f = seed();
        for (const [d, b] of Object.entries(f)) await save(dir, d, b);
        localStorage.setItem("lattice-seeded", "1");
      }
      if (!active) return;
      engine.loadCache(loadedCache);
      const parsed = parse(f);
      const ordered = ensureCaptureOrders(parsed, loadedLayout);
      if (ordered.dirty) {
        await saveLayout(dir, ordered.layout);
      }
      if (!active) return;
      layoutRef.current = ordered.layout;
      setLayout(ordered.layout);
      setFiles(f);
      setReady(true);
      setStatus("Saved locally");
    })().catch((e) => setStatus(String(e)));
    return () => {
      active = false;
    };
  }, [dir]);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    engine.setCrossDayLinks(mode === "3D" && range !== -1);
    const ordered = ensureCaptureOrders(all, layoutRef.current);
    if (ordered.dirty) {
      layoutRef.current = ordered.layout;
      setLayout(ordered.layout);
      persistLayoutAsync(ordered.layout);
    }
    engine.processNotes(all, ordered.layout).then((g) => {
      if (!active) return;
      setGraph({ nodes: g.nodes, edges: g.edges, clusters: g.clusters });
      setEngineInfo(engine.getStatus());
      persistCacheAsync();
    });
    return () => {
      active = false;
    };
  }, [all, ready, mode, range, persistLayoutAsync, persistCacheAsync]);

  const newNote = useCallback(() => {
    if (!ready) return;
    setSelected(date + "@" + crypto.randomUUID());
    setPop("editor");
  }, [date, ready]);

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        pop === "editor" ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229
      )
        return;
      if (
        e.key === "Enter" &&
        !pop &&
        !e.repeat &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !(
          e.target instanceof HTMLElement &&
          (e.target.isContentEditable ||
            e.target.closest("button, a[href], input, textarea, select"))
        )
      ) {
        e.preventDefault();
        newNote();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setPop((v) => (v === "search" ? "" : "search"));
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setPop((v) => (v === "settings" ? "" : "settings"));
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
    setFiles((f) => {
      const next = { ...f, [id]: value };
      const nextNotes = parse(next);
      const ordered = ensureCaptureOrders(nextNotes, layoutRef.current);
      if (ordered.dirty) {
        layoutRef.current = ordered.layout;
        setLayout(ordered.layout);
        persistLayoutAsync(ordered.layout);
      }
      return next;
    });
  }

  const handlePinNote = useCallback(
    (id: string, noteDate: string, x: number, y: number) => {
      setAutoPlacing(false);
      const nextLayout = pinNote(layoutRef.current, id, noteDate, x, y);
      layoutRef.current = nextLayout;
      setLayout(nextLayout);
      persistLayoutAsync(nextLayout);
      setGraph((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) =>
          n.id === id
            ? {
                ...n,
                pinned: true,
                position: { x, y, z: n.position?.z ?? 0 },
              }
            : n,
        ),
      }));
    },
    [persistLayoutAsync],
  );

  const handleUnpinNote = useCallback(
    (id: string) => {
      const nextLayout = unpinNote(layoutRef.current, id);
      layoutRef.current = nextLayout;
      setLayout(nextLayout);
      persistLayoutAsync(nextLayout);
      const target = allRef.current.find((n) => n.id === id);
      if (!target) return;
      const others = allRef.current.filter((n) => n.id !== id);
      engine
        .onNoteAdded({ ...target, pinned: false }, others, nextLayout)
        .then(() =>
          engine.processNotes(allRef.current, nextLayout).then((g) => {
            setGraph({ nodes: g.nodes, edges: g.edges, clusters: g.clusters });
            setEngineInfo(engine.getStatus());
            persistCacheAsync();
          }),
        );
    },
    [persistLayoutAsync, persistCacheAsync],
  );

  const handlePositionsSettled = useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      engine.updateAutoPositions(positions);
      persistCacheAsync();
    },
    [persistCacheAsync],
  );

  const dayKingCount = useMemo(
    () => filtered.filter((n) => n.date === date && n.pinned).length,
    [filtered, date],
  );

  async function triggerKingAutoPlace(overrideKingDistance?: number) {
    if (!ready) return;
    const dayKings = filtered.filter((n) => n.date === date && n.pinned);
    if (dayKings.length < 2) return;
    setAutoPlacing(true);
    try {
      const kingEdges = await engine.computeKingEdges(dayKings);
      setAutoPlaceRequest({
        seq: performance.now(),
        date,
        kingIds: dayKings.map((n) => n.id),
        kingEdges,
        kingDistance: overrideKingDistance ?? spacing.kingDistance,
      });
    } catch (err) {
      setAutoPlacing(false);
      setStatus(String(err));
    }
  }

  async function handleAutoPlaceKings() {
    if (!ready || autoPlacing) return;
    setPop("");
    const dayKings = filtered.filter((n) => n.date === date && n.pinned);
    if (dayKings.length < 2) {
      setStatus("Pin at least 2 notes to auto-place king nodes");
      setTimeout(() => setStatus("Saved locally"), 2400);
      return;
    }
    await triggerKingAutoPlace(spacing.kingDistance);
  }

  function updateNodeDistance(nextValue: number) {
    const clamped = clampDistance(nextValue, 1);
    setSpacing((prev) => ({ ...prev, nodeDistance: clamped }));
  }

  function updateKingDistance(nextValue: number) {
    const clamped = clampDistance(nextValue, 1);
    setSpacing((prev) => ({ ...prev, kingDistance: clamped }));
    if (mode === "2D" && !overview && dayKingCount >= 2) {
      clearTimeout(kingRebalanceTimerRef.current);
      kingRebalanceTimerRef.current = window.setTimeout(() => {
        void triggerKingAutoPlace(clamped);
      }, 80);
    }
  }

  function resetSpacingSettings() {
    clearTimeout(kingRebalanceTimerRef.current);
    setSpacing({ nodeDistance: 1, kingDistance: 1 });
    if (mode === "2D" && !overview && dayKingCount >= 2) {
      void triggerKingAutoPlace(1);
    }
  }

  const handleKingAutoPlaceSettled = useCallback(
    (
      kingUpdates: Array<{ id: string; date: string; x: number; y: number }>,
      autoPositions: Record<string, { x: number; y: number }>,
    ) => {
      const nextLayout = pinNotesBatch(layoutRef.current, kingUpdates);
      layoutRef.current = nextLayout;
      setLayout(nextLayout);
      persistLayoutAsync(nextLayout);

      const kingMap = new Map(kingUpdates.map((u) => [u.id, u]));
      setGraph((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => {
          const ku = kingMap.get(n.id);
          if (ku) {
            return {
              ...n,
              pinned: true,
              position: { x: ku.x, y: ku.y, z: n.position?.z ?? 0 },
            };
          }
          const ap = autoPositions[n.id];
          if (ap) {
            return {
              ...n,
              position: { x: ap.x, y: ap.y, z: n.position?.z ?? 0 },
            };
          }
          return n;
        }),
      }));

      engine.updateAutoPositions(autoPositions);
      persistCacheAsync();
      setAutoPlacing(false);
    },
    [persistLayoutAsync, persistCacheAsync],
  );

  async function handleRebuildCache() {
    if (!ready) return;
    setStatus("Rebuilding semantic cache…");
    setPop("");
    await clearSemanticCache(dir);
    const g = await engine.rebuildCache(allRef.current, layoutRef.current);
    setGraph({ nodes: g.nodes, edges: g.edges, clusters: g.clusters });
    setEngineInfo(engine.getStatus());
    persistCacheAsync();
    setStatus("Semantic cache rebuilt");
    setTimeout(() => setStatus("Saved locally"), 1800);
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
        await layoutQueue.current;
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
          {mode === "2D" && !overview && (
            <button
              className={"auto-place-button" + (autoPlacing ? " active" : "")}
              aria-busy={autoPlacing}
              disabled={!ready}
              title={
                dayKingCount >= 2
                  ? `Auto-place ${dayKingCount} fixed king notes by semantic affinity`
                  : "Drag at least 2 notes to fix them as king notes, then click Auto place"
              }
              onClick={() => void handleAutoPlaceKings()}
            >
              <span
                className={"king-indicator" + (dayKingCount >= 2 ? " ready" : "")}
                aria-hidden="true"
              />
              {autoPlacing ? "Settling…" : "Auto place"}
            </button>
          )}
          <div className="header-actions">
            <button
              title="Settings (⌘,)"
              aria-label="Settings"
              aria-expanded={pop === "settings"}
              className="settings-trigger"
              onClick={() => toggle("settings")}
            >
              <SlidersHorizontal size={15} />
            </button>
            <button
              title="Workspace options"
              aria-label="Workspace options"
              aria-expanded={pop === "options"}
              className="more"
              onClick={() => toggle("options")}
            >
              <Ellipsis size={18} />
            </button>
          </div>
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
                onPinNote={handlePinNote}
                onUnpinNote={handleUnpinNote}
                onPositionsSettled={handlePositionsSettled}
                autoPlaceRequest={autoPlaceRequest}
                onKingAutoPlaceSettled={handleKingAutoPlaceSettled}
                nodeDistance={spacing.nodeDistance}
                kingDistance={spacing.kingDistance}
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
                    {mode === "2D" && !overview && (
                      <button onClick={() => void handleAutoPlaceKings()}>
                        Auto place pinned notes
                      </button>
                    )}
                    <button onClick={() => void handleRebuildCache()}>
                      Rebuild semantic cache
                    </button>
                    <button onClick={() => setPop("settings")}>
                      Settings… <kbd>⌘ ,</kbd>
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
                    <small className="engine-meta">
                      Engine: {engineInfo.modelRevision}
                    </small>
                  </div>
                </>
              )}
              {pop === "settings" && (
                <>
                  <button
                    className="dismiss"
                    title="Dismiss settings"
                    onClick={() => setPop("")}
                  />
                  <div
                    className="settings-panel panel"
                    role="dialog"
                    aria-label="Settings"
                  >
                    <div className="settings-head">
                      <b>Settings</b>
                      <div>
                        {(spacing.nodeDistance !== 1 ||
                          spacing.kingDistance !== 1) && (
                          <button
                            type="button"
                            className="settings-reset"
                            onClick={resetSpacingSettings}
                          >
                            Reset
                          </button>
                        )}
                        <button
                          type="button"
                          title="Close settings"
                          aria-label="Close settings"
                          onClick={() => setPop("")}
                        >
                          <X size={15} />
                        </button>
                      </div>
                    </div>
                    <label className="setting-group">
                      <span className="setting-row">
                        <span>Node distance</span>
                        <span className="setting-value">
                          {Math.round(spacing.nodeDistance * 100)}%
                        </span>
                      </span>
                      <input
                        type="range"
                        aria-label="Node distance"
                        min="0.5"
                        max="2.5"
                        step="0.05"
                        value={spacing.nodeDistance}
                        onChange={(e) =>
                          updateNodeDistance(parseFloat(e.target.value))
                        }
                      />
                      <small className="setting-hint">
                        General settling distance between floating notes
                      </small>
                    </label>
                    <label className="setting-group">
                      <span className="setting-row">
                        <span>King node distance</span>
                        <span className="setting-value">
                          {Math.round(spacing.kingDistance * 100)}%
                        </span>
                      </span>
                      <input
                        type="range"
                        aria-label="King node distance"
                        min="0.5"
                        max="2.5"
                        step="0.05"
                        value={spacing.kingDistance}
                        onChange={(e) =>
                          updateKingDistance(parseFloat(e.target.value))
                        }
                      />
                      <small className="setting-hint">
                        Equilibrium spacing between fixed king notes
                      </small>
                    </label>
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
            isPinned={Boolean(
              activeGraphNote?.pinned ?? layout.notes[selected]?.pinned,
            )}
            onUnpin={() => handleUnpinNote(selected)}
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
