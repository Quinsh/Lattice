import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Paper from "./Paper";
import { createRoot } from "react-dom/client";
import {
  Ellipsis,
  Check,
  ChevronDown,
  Layers,
  Plus,
  Scan,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import SpaceMap from "./SpaceMap";
import SpaceSearch, { type SearchFocus } from "./SpaceSearch";
import { WebWorkerEmbedder } from "./engine/embedder";
import { createSpace, listSpaces, type Space } from "./spaces";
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
import { day, eraseSpaceNotes, parse, load, save, type Files } from "./storage";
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

const modelId = "Xenova/all-MiniLM-L6-v2";
const worker = new WebWorkerEmbedder(modelId);

function App() {
  const [root, setRoot] = useState(() => localStorage.getItem("lattice-dir") || "");
  const [revision, setRevision] = useState(0);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [current, setCurrent] = useState<Space | null>(null);
  const [error, setError] = useState("");
  const lastSpace = "lattice-current-space:" + root;

  useEffect(() => {
    let active = true;
    listSpaces(root).then((items) => {
      if (!active) return;
      const last = localStorage.getItem(lastSpace);
      setSpaces(items);
      setCurrent(items.find((s) => s.dir === last) ?? items[0]);
    }).catch((err) => {
      if (active) setError(String(err));
    });
    return () => { active = false; };
  }, [root, lastSpace]);

  function chooseRoot(path: string) {
    if (root === path) return;
    localStorage.setItem("lattice-dir", path);
    setCurrent(null);
    setError("");
    setRoot(path);
  }

  if (error) return (
    <div className="overlay">
      <div className="modal panel">
        <p>{error}</p>
        <button onClick={async () => {
          const path = await open({ directory: true });
          if (path) chooseRoot(path);
        }}>Choose notes folder…</button>
      </div>
    </div>
  );
  if (!current) return null;

  return (
    <Workspace
      key={JSON.stringify([current.dir, revision])}
      reloadSpace={() => setRevision((v) => v + 1)}
      root={root}
      space={current}
      spaces={spaces}
      chooseRoot={chooseRoot}
      selectSpace={(next) => {
        localStorage.setItem(lastSpace, next.dir);
        if (!spaces.some((s) => s.dir === next.dir)) {
          setSpaces([...spaces, next]);
        }
        setCurrent(next);
      }}
    />
  );
}

function Workspace({ root, space, spaces, chooseRoot, selectSpace, reloadSpace }: {
  reloadSpace: () => void;
  root: string;
  space: Space;
  spaces: Space[];
  chooseRoot: (path: string) => void;
  selectSpace: (space: Space) => void;
}) {
  const dir = space.dir;
  const [engine] = useState(() => new LatticeSemanticEngine({ modelId }, null, worker));
  const [spaceName, setSpaceName] = useState("");
  const [spaceError, setSpaceError] = useState("");
  const eraseDialog = useRef<HTMLDialogElement>(null);
  const eraseStarted = useRef(false);
  const [erasing, setErasing] = useState(false);
  const [eraseError, setEraseError] = useState("");
  const [switching, setSwitching] = useState(false);
  const [files, setFiles] = useState<Files>({}),
    [layout, setLayout] = useState<WorkspaceLayoutFile>(emptyLayout),
    [status, setStatus] = useState("Loading"),
    [ready, setReady] = useState(false),
    [grid, setGrid] = useState(false),
    [stars, setStars] = useState(true),
    [pop, setPop] = useState(""),
    [tasks, setTasks] = useState(true),
    [notes, setNotes] = useState(true),
    [completed, setCompleted] = useState(true),
    [reset, setReset] = useState(0),
    [searchFocus, setSearchFocus] = useState<SearchFocus | null>(null),
    [selected, setSelected] = useState(""),
    [engineInfo, setEngineInfo] = useState(() => engine.getStatus()),
    [autoPlacing, setAutoPlacing] = useState(false),
    [autoPlaceRequest, setAutoPlaceRequest] = useState<AutoPlaceRequest | null>(
      null,
    ),
    [spacing, setSpacing] = useState<PhysicsSpacingSettings>(loadPhysicsSettings),
    [indexedNotes, setIndexedNotes] = useState<AtomicNote[] | null>(null),
    [graph, setGraph] = useState<{
      nodes: AtomicNote[];
      edges: SemanticEdge[];
      clusters: TopicCluster[];
    }>({ nodes: [], edges: [], clusters: [] });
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
  const persistLayoutAsync = useCallback(
    (nextLayout: WorkspaceLayoutFile) => {
      if (eraseStarted.current) return;
      const targetDir = dir;
      const writing = layoutQueue.current.then(() =>
        saveLayout(targetDir, nextLayout),
      );
      layoutQueue.current = writing.catch(() => {});
    },
    [dir],
  );

  const persistCacheAsync = useCallback(() => {
    if (eraseStarted.current) return;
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
      const [f, loadedLayout, loadedCache] = await Promise.all([
        load(dir),
        loadLayout(dir),
        loadSemanticCache(dir),
      ]);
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
    const ordered = ensureCaptureOrders(all, layoutRef.current);
    if (ordered.dirty) {
      layoutRef.current = ordered.layout;
      setLayout(ordered.layout);
      persistLayoutAsync(ordered.layout);
    }
    engine.processNotes(all, ordered.layout).then((g) => {
      if (!active) return;
      setGraph({ nodes: g.nodes, edges: g.edges, clusters: g.clusters });
      setIndexedNotes(all);
      setEngineInfo(engine.getStatus());
      persistCacheAsync();
    });
    return () => {
      active = false;
    };
  }, [all, ready, persistLayoutAsync, persistCacheAsync]);

  const newNote = useCallback(() => {
    if (!ready) return;
    setSelected(day() + "@" + crypto.randomUUID());
    setPop("editor");
  }, [ready]);

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        eraseDialog.current?.open ||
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
      if ((e.metaKey || e.ctrlKey) && ["f", "k"].includes(e.key.toLowerCase())) {
        e.preventDefault();
        setPop("search");
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setPop((v) => (v === "settings" ? "" : "settings"));
      }
      if (e.key === "Escape") {
        setPop("");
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
          (completed || !n.isCompleted),
      ),
    [graph, tasks, notes, completed],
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
                position: { x, y },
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

  const kingCount = useMemo(
    () => filtered.filter((n) => n.pinned).length,
    [filtered],
  );

  async function triggerKingAutoPlace(overrideKingDistance?: number) {
    if (!ready) return;
    const kings = filtered.filter((n) => n.pinned);
    if (kings.length < 2) return;
    setAutoPlacing(true);
    try {
      const kingEdges = await engine.computeKingEdges(kings);
      setAutoPlaceRequest({
        seq: performance.now(),
        kingIds: kings.map((n) => n.id),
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
    const kings = filtered.filter((n) => n.pinned);
    if (kings.length < 2) {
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
    if (kingCount >= 2) {
      clearTimeout(kingRebalanceTimerRef.current);
      kingRebalanceTimerRef.current = window.setTimeout(() => {
        void triggerKingAutoPlace(clamped);
      }, 80);
    }
  }

  function resetSpacingSettings() {
    clearTimeout(kingRebalanceTimerRef.current);
    setSpacing({ nodeDistance: 1, kingDistance: 1 });
    if (kingCount >= 2) {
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
              position: { x: ku.x, y: ku.y },
            };
          }
          const ap = autoPositions[n.id];
          if (ap) {
            return {
              ...n,
              position: { x: ap.x, y: ap.y },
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

  async function flushWrites() {
    await queue.current;
    await layoutQueue.current;
    await cacheQueue.current;
  }

  async function eraseAll() {
    if (!ready || !all.length || eraseStarted.current) return;
    eraseStarted.current = true;
    setErasing(true);
    setEraseError("");
    clearTimeout(kingRebalanceTimerRef.current);
    try {
      await flushWrites();
      await clearSemanticCache(dir);
      await eraseSpaceNotes(dir, files);
      if (!isTauri()) await saveLayout(dir, emptyLayout());
      // Remount with a fresh engine so old positions and in-flight results
      // cannot repopulate this Space after erasure.
      reloadSpace();
    } catch (err) {
      eraseStarted.current = false;
      setErasing(false);
      setEraseError(err instanceof Error ? err.message : String(err));
    }
  }

  async function switchSpace(target?: Space) {
    if (switching) return;
    setSwitching(true);
    setSpaceError("");
    try {
      await flushWrites();
      const next = target ?? await createSpace(root, spaceName);
      selectSpace(next);
      setPop("");
    } catch (err) {
      setSpaceError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitching(false);
    }
  }

  function pick(n: AtomicNote) {
    if (!ready) return;
    setSelected(n.id);
    setPop("editor");
  }

  const toggle = (s: string) => setPop(pop === s ? "" : s);

  async function folder() {
    if (isTauri()) {
      const path = await open({ directory: true });
      if (path) {
        await flushWrites();
        setPop("");
        chooseRoot(path);
      }
    } else setPop("folder");
  }

  return (
    <main>
      <div className="shell">
        <header data-tauri-drag-region className="space-header">
          <button
            className="space-picker"
            title="Switch or create a Space"
            aria-expanded={pop === "spaces"}
            onClick={() => {
              setSpaceError("");
              setSpaceName("");
              toggle("spaces");
            }}
          >
            <Layers size={15} />
            <span>{space.name}</span>
            <ChevronDown size={13} />
          </button>
          <button
            className={"auto-place-button" + (autoPlacing ? " active" : "")}
            aria-busy={autoPlacing}
            disabled={!ready}
            title={
              kingCount >= 2
                ? `Auto-place ${kingCount} fixed king notes by semantic affinity`
                : "Drag at least 2 notes to fix them as king notes, then click Auto place"
            }
            onClick={() => void handleAutoPlaceKings()}
          >
            <span
              className={"king-indicator" + (kingCount >= 2 ? " ready" : "")}
              aria-hidden="true"
            />
            {autoPlacing ? "Settling…" : "Auto place"}
          </button>
          {pop === "search" ? (
            <SpaceSearch
              preview={setSearchFocus}
              engine={engine}
              notes={indexedNotes === all ? all : null}
              pick={pick}
              close={() => setPop("")}
            />
          ) : (
            <button
              className="search-bar search-launch"
              aria-label="Search this Space"
              aria-keyshortcuts="Meta+f Control+f Meta+k Control+k"
              onClick={() => setPop("search")}
            >
              <Search size={14} />
              <span>Search this Space</span>
              <kbd>⌘ F</kbd>
            </button>
          )}
          <div className="header-actions">
            <button
              className="settings-trigger"
              title="Fit all notes"
              aria-label="Fit all notes"
              onClick={() => { setReset((v) => v + 1); setPop(""); }}
            >
              <Scan size={16} />
            </button>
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
              <SpaceMap
                clusters={graph.clusters}
                notes={filtered}
                emptySpace={indexedNotes !== null && graph.nodes.length === 0}
                edges={edges}
                preview={pop === "search" && searchFocus
                  ? graph.nodes.find((note) => note.id === searchFocus.id)
                  : undefined}
                panelLeft={pop === "search" ? searchFocus?.panelLeft : undefined}
                selected={pop === "editor" ? selected : ""}
                grid={grid}
                stars={stars}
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
                      Search notes <kbd>⌘ F</kbd>
                    </button>
                    <button onClick={folder}>Choose notes folder…</button>
                    <button
                      onClick={() => {
                        setReset(reset + 1);
                        setPop("");
                      }}
                    >
                      Fit map
                    </button>
                    <button onClick={() => void handleAutoPlaceKings()}>
                      Auto place pinned notes
                    </button>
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
                    <div className="erase-section">
                      <button
                        className="erase-trigger"
                        disabled={!ready || !all.length}
                        onClick={() => {
                          setEraseError("");
                          eraseDialog.current?.showModal();
                        }}
                      >
                        <Trash2 size={14} /> Erase all notes in this Space…
                      </button>
                    </div>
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
        <dialog
          ref={eraseDialog}
          className="discard-note erase-dialog"
          aria-labelledby="erase-title"
          aria-describedby="erase-message"
          onCancel={(e) => { if (erasing) e.preventDefault(); }}
        >
          <h2 id="erase-title">Erase {all.length === 1 ? "1 note" : `all ${all.length} notes`} from “{space.name}”?</h2>
          <p id="erase-message">
            {isTauri() && navigator.userAgent.includes("Mac")
              ? "This moves the notes and their pin layout to Trash, including notes hidden by filters."
              : "This permanently deletes all notes and pins, including notes hidden by filters."}
            {" "}The Space will stay. Other Spaces won’t change.
          </p>
          {eraseError && <p role="alert">{eraseError}</p>}
          <div>
            <button disabled={erasing} onClick={() => eraseDialog.current?.close()}>
              Cancel
            </button>
            <button disabled={erasing} onClick={() => void eraseAll()}>
              {erasing ? "Erasing…" : "Erase all notes"}
            </button>
          </div>
        </dialog>
        {pop === "editor" && (
          <Paper
            key={selected}
            spaceName={space.name}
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
      {["spaces", "folder"].includes(pop) && (
        <div className="overlay" onClick={() => setPop("")}>
          <div className="modal panel" onClick={(e) => e.stopPropagation()}>
            <div className="modalhead">
              <b>{pop === "spaces" ? "Spaces" : "Local workspace"}</b>
              <button title="Close" onClick={() => setPop("")}>
                <X size={16} />
              </button>
            </div>
            {pop === "spaces" ? (
              <>
                <form className="new-space" onSubmit={(event) => {
                  event.preventDefault();
                  void switchSpace();
                }}>
                  <input
                    autoFocus
                    aria-label="New Space name"
                    placeholder="New Space name"
                    maxLength={64}
                    value={spaceName}
                    onChange={(event) => {
                      setSpaceName(event.target.value);
                      setSpaceError("");
                    }}
                  />
                  <button disabled={switching || !spaceName.trim()} type="submit">
                    <Plus size={14} /> Create
                  </button>
                </form>
                {spaceError && <p role="alert">{spaceError}</p>}
                {spaces.map((item) => (
                  <button
                    className="result space-result"
                    aria-current={item.dir === dir}
                    key={item.dir}
                    disabled={switching}
                    onClick={() => void switchSpace(item)}
                  >
                    <Layers size={15} />
                    <span>{item.name}</span>
                    {item.dir === dir && <Check size={15} />}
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
