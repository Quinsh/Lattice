import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import Paper from "./Paper";
import { openReader, readerHistory, type Reading } from "./readerHistory";
import { CloseGuard } from "./closeGuard";
import { createRoot } from "react-dom/client";
import {
  Ellipsis,
  ChevronDown,
  Layers,
  Scan,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useFolderPicker } from "./useFolderPicker";
import SpaceMapView, { type MapControls } from "./SpaceMap";
import SpaceSearch, { type SearchFocus } from "./SpaceSearch";
import { SpaceSession, message } from "./spaceSession";
import { usePinPlacement } from "./usePinPlacement";
import { useSpaceIndex } from "./useSpaceIndex";
import { createSpace, listSpaces, type Space } from "./spaces";
import type { AtomicNote } from "./engine/semanticEngine";
import { pinNote, unpinNote } from "./layoutStore";
import { placementCurrent, type PlacementUndo, type SettledMap } from "./placementUndo";
import { Popover, ReviewDialog, ShortcutDialog, SpaceDialog, SpaceRows } from "./WorkspaceDialogs";
import { newNoteId, type RecoveredDraft } from "./drafts";
import { useDraftRecovery } from "./useDraftRecovery";
import "./style.css";

const SpaceMap = memo(SpaceMapView);
const closeGuard = new CloseGuard();
type Feedback = {
  text: string;
  change?: "Archive" | "Pins";
  archive?: { id: string; view?: SettledMap };
  placement?: PlacementUndo;
};

function preferred(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function remember(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Preferences are optional. */ }
}

// Keep ordinary local opens quiet. A removable drive or volume can stall
// discovery for much longer, before the Space picker is even available.
function OpeningFolder({ choose, picking }: { choose: () => void; picking: boolean }) {
  const [stage, setStage] = useState<"initial" | "waiting" | "slow">("initial");
  useEffect(() => {
    const waiting = setTimeout(() => setStage("waiting"), 320);
    const slow = setTimeout(() => setStage("slow"), 3500);
    return () => { clearTimeout(waiting); clearTimeout(slow); };
  }, []);
  return (
    <main className="shell" data-tauri-drag-region>
      <div className="empty-location" role="status">
        {stage !== "initial" && <strong>Opening your notes folder…</strong>}
        {stage === "slow" && isTauri() && <>
          <span>If the folder is on another drive, check its connection.</span>
          <button disabled={picking} onClick={choose}>Choose notes folder…</button>
        </>}
      </div>
    </main>
  );
}

function App() {
  const [root, setRoot] = useState(() => preferred("lattice-dir") || "");
  const [revision, setRevision] = useState<{ key: number; erased?: string }>({ key: 0 });
  const [missing, setMissing] = useState<{ dir: string; choices: Space[] }>();
  const [current, setCurrent] = useState<Space | null>(null);
  const [error, setError] = useState("");
  const { picking, pick } = useFolderPicker(chooseRoot, setError);
  const lastSpace = "lattice-current-space:" + root;

  useLayoutEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const unregister = getCurrentWindow().onCloseRequested(async event => {
      const allowed = active && await closeGuard.allowClose();
      if (!allowed || !active) event.preventDefault();
    });
    return () => {
      active = false;
      void unregister.then(stop => stop()).catch(() => {});
    };
  }, []);

  useLayoutEffect(() => {
    if (current || picking || error || missing) return;
    let active = true;
    const last = preferred(lastSpace);
    // Only a first open may bootstrap the default folder. A missing Space
    // must not redirect the next capture or draft recovery into the root.
    const bootstrap = !root && last === null;
    listSpaces(root, bootstrap).then((items) => {
      if (!active) return;
      const dir = last ?? root;
      const next = items.find(s => s.dir === dir);
      if (!next) return setMissing({ dir, choices: items });
      if (isTauri() && bootstrap && preferred(lastSpace) === null) remember(lastSpace, dir);
      setCurrent(next);
    }).catch((err) => {
      if (active) setError(message(err) || "Couldn’t read the list of Spaces.");
    });
    return () => { active = false; };
  }, [root, lastSpace, current, picking, error, missing]);

  function selectSpace(next: Space) {
    remember(lastSpace, next.dir);
    retry();
    setCurrent(next);
  }

  function retry() {
    setError("");
    setMissing(undefined);
  }

  function chooseRoot(path: string) {
    remember("lattice-dir", path);
    setCurrent(null);
    retry();
    setRoot(path);
  }

  if (error || missing) {
    const name = isTauri() && missing?.dir.split("/").pop();
    return (
      <main className="overlay">
        <section className="modal panel" role="alertdialog" aria-labelledby="opening-title" aria-describedby="opening-detail">
          <h2 id="opening-title">{missing
            ? (name ? "“" + name + "”" : "Your last Space") + " is unavailable"
            : "Couldn’t open your notes folder"}</h2>
          <p id="opening-detail">{!missing ? error : isTauri()
            ? "Check the folder in Finder or open a Space below."
            : "Try again or open a Space below."}</p>
          {missing && error && <p role="alert">{error}</p>}
          <button autoFocus disabled={picking} onClick={retry}>Try again</button>
          {isTauri() && <button disabled={picking} onClick={pick}>Choose notes folder…</button>}
          {missing && <div className="available-spaces">
            <SpaceRows spaces={missing.choices} busy={picking} choose={selectSpace} />
          </div>}
        </section>
      </main>
    );
  }
  if (!current || picking) return <OpeningFolder key={root} choose={pick} picking={picking} />;

  return (
    <Workspace
      key={JSON.stringify([current.dir, revision.key])}
      afterErase={revision.erased === current.dir}
      reloadSpace={reason => setRevision(v => ({ key: v.key + 1, erased: reason === "erase" ? current.dir : undefined }))}
      root={root}
      space={current}
      chooseRoot={chooseRoot}
      selectSpace={selectSpace}
    />
  );
}

function Workspace({ root, space, chooseRoot, selectSpace, reloadSpace, afterErase }: {
  reloadSpace: (reason?: "erase") => void;
  afterErase: boolean;
  root: string;
  space: Space;
  chooseRoot: (path: string) => void;
  selectSpace: (space: Space) => void;
}) {
  const dir = space.dir;
  const [session] = useState(() => new SpaceSession(dir, root));
  const { active: all, archived, notes: documents, layout, ready: loaded, loadError, layoutError, readOnlyLayout, warnings, legacyConflicts } =
    useSyncExternalStore(session.subscribe, session.snapshot);
  const [arranging, setArranging] = useState(false);
  const index = useSpaceIndex(session);
  const { graph, engine } = index;
  useEffect(() => {
    if (isTauri()) return;
    function protectPins(event: BeforeUnloadEvent) {
      if (!session.hasUnsavedLayout) return;
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", protectPins);
    return () => window.removeEventListener("beforeunload", protectPins);
  }, [session]);
  useEffect(() => {
    const controller = new AbortController();
    void session.open(controller.signal);
    return () => controller.abort();
  }, [session]);

  const mapControls = useRef<MapControls>(null);
  const canCloseNote = useRef<() => boolean>(null);
  const reloadDialog = useRef<HTMLDialogElement>(null);
  const [recovery, setRecovery] = useState<RecoveredDraft>();
  const [reader, move] = useReducer(readerHistory, openReader(""));
  const [readerSession, nextReader] = useReducer((n: number) => n + 1, 0);
  const selected = reader.current.id;
  const [resumeSearch, setResumeSearch] = useState<Reading>();
  const resultTop = useRef(0);
  const previousResultsTop = useRef(0);
  const searchOpener = useRef<HTMLElement | null>(null);
  const [spaceError, setSpaceError] = useState("");
  const [createdId, setCreatedId] = useState("");
  const eraseDialog = useRef<HTMLDialogElement>(null);
  const eraseStarted = useRef(false);
  const [erasing, setErasing] = useState(false);
  const [eraseError, setEraseError] = useState("");
  const [changingSpace, setSwitching] = useState(false);
  const [folderError, setFolderError] = useState("");
  const { picking, pick: chooseFolder } = useFolderPicker(chooseRoot, setFolderError, async () => {
    cancelAutoPlace();
    await flushWrites();
  });
  const switching = changingSpace || picking;
  const [feedback, setFeedback] = useState<Feedback>(),
    [grid, setGrid] = useState(() => preferred("lattice-grid") === "true"),
    [stars, setStars] = useState(() => preferred("lattice-stars") !== "false"),
    [pop, setPop] = useState(""),
    [tasks, setTasks] = useState(true),
    [notes, setNotes] = useState(true),
    [completed, setCompleted] = useState(true),
    [reset, setReset] = useState(0),
    [searchFocus, setSearchFocus] = useState<SearchFocus | null>(null);
  const browsing = pop === "note-search";
  const searching = pop === "search" || browsing;
  const undoButton = useRef<HTMLButtonElement>(null);
  const activeNote = all.find((n) => n.id === selected);
  const originals = useMemo(() => session.originalLines, [session, documents]);
  const links = index.links;

  const { ready, draftCount, reviewDraft, keptDraft } = useDraftRecovery({
    session, loaded, afterErase, pop, switching, eraseStarted,
    review(draft) {
      if (!draft) {
        setPop("");
        notify("No other drafts are available.");
        return;
      }
      setRecovery(draft);
      move({ kind: "open", id: draft.id });
      setPop("editor");
    },
    warn: damaged => notify(damaged
      ? "A recovery draft couldn’t be read. It remains stored on this device."
      : "Draft recovery is unavailable on this device."),
  });

  useEffect(() => {
    remember("lattice-stars", String(stars));
    remember("lattice-grid", String(grid));
  }, [stars, grid]);

  function notify(text: string) {
    setFeedback({ text });
  }

  const filtered = useMemo(
    () =>
      graph.nodes.filter(
        (n) =>
          (n.isTask ? tasks : notes) &&
          (completed || !n.isCompleted),
      ),
    [graph, tasks, notes, completed],
  );

  const canPlace = ready && !readOnlyLayout && !index.indexing && !index.error;
  const placement = usePinPlacement({
    session, index, filtered, mapControls, canPlace, previous: feedback?.placement, report: setFeedback,
  });
  const { spacing, pendingPlacement, autoPlacing, kingCount, cancelAutoPlace } = placement;
  const visible: Feedback | undefined = !pendingPlacement ? feedback
    : pendingPlacement.distance ? { text: "Arranging pins…", placement: pendingPlacement } : undefined;
  const status = visible?.placement && !placementCurrent(layout, visible.placement) ? undefined : visible;

  const savingLayout = !!status?.change && session.hasUnsavedLayout && !layoutError;
  const statusText = status?.change && layoutError ? status.change + " not saved"
    : savingLayout ? "Saving changes…" : status?.text;
  const optionsOpen = pop === "options";
  useEffect(() => {
    if (!feedback || savingLayout || optionsOpen) return;
    const duration = feedback.archive || feedback.placement ? 10000 : 3600;
    const timer = window.setTimeout(() => setFeedback(undefined), duration);
    return () => clearTimeout(timer);
  }, [feedback, savingLayout, optionsOpen]);

  const newNote = useCallback(() => {
    if (!ready || switching || pop === "editor") return;
    setRecovery(undefined);
    move({ kind: "open", id: newNoteId() });
    setPop("editor");
  }, [ready, switching, pop]);

  const cancelSearch = useCallback(() => {
    if (browsing) {
      resultTop.current = previousResultsTop.current;
      setPop("editor");
    } else {
      if (searchOpener.current?.isConnected) searchOpener.current.focus({ preventScroll: true });
      setPop("");
    }
  }, [browsing]);

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        eraseDialog.current?.open ||
        reloadDialog.current?.open ||
        pop === "spaces" || pop === "folder" || pop === "archive" || pop === "journal" || pop === "shortcuts" || switching ||
        pop === "editor" ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229
      )
        return;
      const command = e.metaKey || e.ctrlKey;
      if (!pop && !command && !e.altKey && !e.shiftKey &&
          (e.target === document.body || (e.target instanceof HTMLElement &&
            e.target.matches("header button, .capture-action"))) &&
          ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        mapControls.current?.focusCenter();
        return;
      }
      if ((!pop || pop === "settings") && command && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z" &&
          undoButton.current && !(e.target instanceof HTMLElement &&
            (e.target.isContentEditable || e.target.closest("input:not([type=range]), textarea, select")))) {
        e.preventDefault();
        if (!e.repeat) undoButton.current.click();
        return;
      }
      if (!pop && !e.altKey && (e.key === "?" || (e.key === "/" && (e.shiftKey || command)))) {
        e.preventDefault();
        setPop("shortcuts");
        return;
      }
      if (!pop && command && !e.altKey && ["0", "+", "=", "-"].includes(e.key)) {
        e.preventDefault();
        if (e.key === "0") setReset(v => v + 1);
        else mapControls.current?.zoom(e.key === "-" ? -1 : 1);
        return;
      }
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
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        if (!e.repeat) newNote();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && ["f", "k"].includes(e.key.toLowerCase())) {
        e.preventDefault();
        if (!searching) {
          searchOpener.current = !pop && document.activeElement instanceof HTMLElement
            ? document.activeElement : null;
          setPop("search");
        }
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setPop((v) => (v === "settings" ? "" : "settings"));
      }
      if (e.key === "Escape") {
        if (searching) {
          e.preventDefault();
          return cancelSearch();
        }
        setPop("");
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [newNote, pop, switching, searching, cancelSearch]);

  const hidden = graph.nodes.length - filtered.length;
  function showAll() {
    cancelAutoPlace();
    setTasks(true);
    setCompleted(true);
    setNotes(true);
  }

  function revealCategory(note: AtomicNote) {
    if (note.isTask) {
      setTasks(true);
      if (note.isCompleted) setCompleted(true);
    } else setNotes(true);
  }

  async function write(id: string, value: string) {
    cancelAutoPlace();
    const creating = !session.snapshot().notes.some(n => n.id === id);
    await session.write(id, value);
    if (!creating) return;
    const saved = session.snapshot().notes.find(n => n.id === id);
    if (saved) {
      revealCategory(saved);
      setCreatedId(saved.id);
    }
  }

  const handlePinNote = useCallback(
    (id: string, noteDate: string, x: number, y: number) => {
      cancelAutoPlace();
      session.updateLayout(pinNote(session.snapshot().layout, id, noteDate, x, y));
    }, [session, cancelAutoPlace],
  );

  const handleUnpinNote = useCallback((id: string) => {
    cancelAutoPlace();
    session.updateLayout(unpinNote(session.snapshot().layout, id));
  }, [session, cancelAutoPlace]);

  function handleRebuildCache() {
    setPop("");
    cancelAutoPlace();
    index.rebuild();
  }

  async function flushWrites() {
    await session.flush();
    await index.flushCache();
  }

  useLayoutEffect(() => closeGuard.attach({
    blocked: () => eraseStarted.current || canCloseNote.current?.() === false,
    flushCache: index.flushCache,
    flushWrites: async () => {
      await session.flush();
      mapControls.current?.flushCamera();
    },
  }), [session, index.flushCache]);

  async function eraseAll() {
    if (!ready || !documents.length || eraseStarted.current) return;
    eraseStarted.current = true;
    setErasing(true);
    setEraseError("");
    cancelAutoPlace();
    try {
      await index.erase();
      reloadSpace("erase");
    } catch (err) {
      eraseStarted.current = false;
      setErasing(false);
      setEraseError(err instanceof Error ? err.message : String(err));
    }
  }

  async function switchSpace(spaceName: string, target?: Space) {
    if (switching) return;
    cancelAutoPlace();
    setSwitching(true);
    setSpaceError("");
    try {
      await flushWrites();
      const next = target ?? await createSpace(root, spaceName, { dir, opened: session.folderIdentity });
      selectSpace(next);
      if (next.dir === dir) reloadSpace();
      setPop("");
    } catch (err) {
      setSpaceError(message(err));
    } finally {
      setSwitching(false);
    }
  }

  const pick = useCallback((n: AtomicNote, query?: string) => {
    if (!ready || switching || (pop && !searching)) return;
    // Picking a match, even in the same document, starts a fresh reading.
    if (browsing) nextReader();
    setRecovery(undefined);
    move({ kind: "open", id: n.id, query });
    setPop("editor");
  }, [ready, switching, pop, searching, browsing]);

  useEffect(() => {
    if (!searching && resumeSearch) setResumeSearch(undefined);
    if (!searching && pop !== "editor") {
      searchOpener.current = null;
      if (selected) move({ kind: "open", id: "" });
    }
  }, [pop, searching, resumeSearch, selected]);

  const toggle = (s: string) => setPop(pop === s ? "" : s);

  function restore(id: string, reveal = true, view?: SettledMap) {
    if (!session.archive(id, false)) return;
    cancelAutoPlace();
    if (view) mapControls.current?.restore(view);
    const note = session.snapshot().active.find(n => n.id === id);
    if (reveal && note) revealCategory(note);
    setPop("");
    setFeedback({ text: "Note restored", change: "Archive" });
  }

  function undo() {
    if (status?.archive) return restore(status.archive.id, false, status.archive.view);
    if (status?.placement) placement.undo(status.placement);
  }

  function folder() {
    if (switching) return;
    if (!isTauri()) return setPop("folder");
    setFolderError("");
    void chooseFolder();
  }

  async function reload() {
    if (switching) return;
    cancelAutoPlace();
    setSwitching(true);
    setPop("");
    try {
      await flushWrites();
      reloadSpace();
    } catch {
      reloadDialog.current?.showModal();
    } finally { setSwitching(false); }
  }

  const folderAlert = folderError && <p role="alert" className="folder-error">{folderError}</p>;
  const autoPlaceDisabled = !canPlace || arranging || autoPlacing || !!pendingPlacement;
  function placePins() {
    setPop("");
    placement.place();
  }

  const notices = [...new Set([
    layoutError && (readOnlyLayout ? "Pinning and archiving unavailable. " : "Pin and archive changes not saved. ") + layoutError,
    ...warnings, index.error, index.cacheError,
    placement.spacingError ? "Spacing couldn’t be saved. Adjust it to retry or reload the saved settings." : "",
  ].filter(Boolean))];
  // An initial index can take much longer than the Markdown write. Keep
  // the newest capture reachable until its card can take over.
  const savedWhileLoading = !graph.nodes.length && createdId ? all.find(n => n.id === createdId) : undefined;
  const indexingMessage = index.warming ? "Starting local search…"
    : (index.rebuilding ? "Rebuilding search index" : "Indexing notes") +
      (index.progress ? ` · ${index.progress}` : "…");

  return (
    <main>
      <div className="shell" inert={switching} aria-busy={switching}>
        <header data-tauri-drag-region className="space-header">
          <button
            className="space-picker"
            title={space.name + " · Switch or create a Space"}
            aria-expanded={pop === "spaces"}
            onClick={() => {
              setSpaceError("");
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
            disabled={autoPlaceDisabled}
            title={
              kingCount >= 2
                ? `Arrange ${kingCount} pinned notes by similarity`
                : "Drag two notes to pin them, then choose Auto place"
            }
            onClick={placePins}
          >
            <span
              className={"king-indicator" + (kingCount >= 2 ? " ready" : "")}
              aria-hidden="true"
            />
            {autoPlacing ? "Settling…" : "Auto place"}
          </button>
          {searching ? (
            <SpaceSearch
              resume={resumeSearch}
              resultTop={resultTop}
              preview={setSearchFocus}
              engine={engine}
              findTitle={links.title}
              notes={all}
              layout={layout}
              indexing={!ready || index.indexing}
              offline={!!index.error}
              pick={pick}
              close={() => setPop("")}
              cancel={cancelSearch}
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
              title="Fit all notes (⌘0)"
              aria-keyshortcuts="Meta+0 Control+0"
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
              onClick={() => { setFolderError(""); toggle("options"); }}
            >
              <Ellipsis size={18} />
            </button>
          </div>
        </header>
        <div className="workspace">
          <section className="space">
            <div className="maparea">
              <SpaceMap
                controls={mapControls}
                cameraId={session.folderIdentity ? "folder:" + session.folderIdentity : dir}
                clusters={graph.clusters}
                notes={filtered}
                emptySpace={ready && all.length === 0}
                allNotes={graph.nodes}
                arranging={arranging}
                allowPeek={!pop}
                createdId={index.indexing || notices.length ? undefined : createdId}
                onArranging={setArranging}
                layoutReadOnly={readOnlyLayout || !ready}
                onDragStart={searching ? () => setPop("") : undefined}
                onAutoPlaceCancelled={cancelAutoPlace}
                edges={graph.edges}
                modelRevision={graph.modelRevision}
                pinCandidates={graph.pinCandidates}
                preview={searching && searchFocus
                  ? graph.nodes.find((note) => note.id === searchFocus.id)
                  : undefined}
                panelLeft={searching ? searchFocus?.panelLeft : undefined}
                selected={pop === "editor" && activeNote ? selected : ""}
                grid={grid}
                stars={stars}
                covered={switching || ["editor", "archive", "journal", "spaces", "folder", "shortcuts"].includes(pop)}
                reset={reset}
                pick={searching && searchFocus
                  ? note => pick(note, searchFocus.id === note.id ? searchFocus.query : undefined)
                  : pick}
                onPinNote={handlePinNote}
                onUnpinNote={handleUnpinNote}
                onPositionsSettled={index.settled}
                autoPlaceRequest={placement.request}
                onKingAutoPlaceSettled={placement.settled}
                nodeDistance={spacing.nodeDistance}
                kingDistance={spacing.kingDistance}
              />
              {(!graph.nodes.length || (arranging && filtered.length > 0)) && !searching && (
                <div className="empty-location" role="status">
                  {loadError ? <>
                    <strong>Couldn’t open this Space</strong>
                    <span>{loadError}</span>
                    <button onClick={() => reloadSpace()}>Try again</button>
                    {isTauri() && <button onClick={folder}>Choose notes folder…</button>}
                    {!optionsOpen && folderAlert}
                  </> : !ready ? "Opening Space…" : all.length ? <>
                    <strong>{arranging ? "Arranging" : "Organizing"} {all.length} {all.length === 1 ? "note" : "notes"}…</strong>
                    <span>{savedWhileLoading
                      ? "Saved locally" + (index.progress ? " · " + index.progress + " indexed" : "")
                      : index.progress ? `Indexing locally · ${index.progress}` : "You can write or search while the map loads."}</span>
                    <div>
                      {savedWhileLoading && <button onClick={() => pick(savedWhileLoading)}>Open saved note</button>}
                      <button onClick={() => setPop("search")}>Browse recent notes</button>
                    </div>
                  </> : archived.length ? <>
                    <strong>No active notes</strong>
                    <button onClick={() => setPop("archive")}>View archived notes ({archived.length})</button>
                  </> : warnings.length ? "No readable notes" : <>
                    <strong>Your first note starts here</strong>
                    <span>Press <kbd>Enter</kbd> to write. Drag a note to pin it.</span>
                  </>}
                </div>
              )}
              {hidden > 0 && !searching && (
                <button className={filtered.length ? "filter-count" : "filter-count centered"} onClick={showAll}>
                  {filtered.length ? hidden + " hidden" : "All notes hidden by filters"} · Show all
                </button>
              )}
              {pop === "options" && (
                <Popover name="Workspace options" className="filter" close={() => setPop("")}>
                    <button onClick={newNote} disabled={!ready}>New Markdown note <kbd>⌘ N</kbd></button>
                    <button onClick={() => setPop("search")}>
                      Search notes <kbd>⌘ F</kbd>
                    </button>
                    {draftCount > 0 && <button onClick={reviewDraft}>
                      Review next draft ({draftCount})
                    </button>}
                    {archived.length > 0 && <button onClick={() => setPop("archive")}>
                      Archived notes ({archived.length})
                    </button>}
                    {originals.length > 0 && <button onClick={() => setPop("journal")}>
                      Original scratchpad lines ({originals.length})
                    </button>}
                    <button onClick={folder}>Choose notes folder…</button>
                    {folderAlert}
                    <button onClick={reload}>{isTauri() ? "Reload from disk" : "Reload Space"}</button>
                    <button
                      onClick={() => {
                        setReset(reset + 1);
                        setPop("");
                      }}
                    >
                      Fit map <kbd>⌘ 0</kbd>
                    </button>
                    <button disabled={autoPlaceDisabled} onClick={placePins}>
                      Auto place pinned notes
                    </button>
                    <button disabled={!ready || !all.length || index.rebuilding} onClick={handleRebuildCache}>
                      Rebuild semantic cache
                    </button>
                    <button onClick={() => setPop("shortcuts")}>
                      Keyboard shortcuts <kbd>?</kbd>
                    </button>
                    <button onClick={() => setPop("settings")}>
                      Settings… <kbd>⌘ ,</kbd>
                    </button>
                    {[
                      ["Tasks", tasks, setTasks],
                      ["Notes", notes, setNotes],
                      ["Completed tasks", completed, setCompleted],
                      ["Starfield", stars, setStars],
                      ["Grid", grid, setGrid],
                    ].map(([l, v, fn]) => (
                      <label key={String(l)}>
                        <input
                          type="checkbox"
                          checked={Boolean(v)}
                          onChange={() => {
                            if (fn !== setGrid && fn !== setStars) cancelAutoPlace();
                            (fn as (b: boolean) => void)(!v);
                          }}
                        />
                        {String(l)}
                      </label>
                    ))}
                    <small className="engine-meta">
                      {!all.length ? "Local search" : index.indexing ? "Indexing locally…"
                        : "Engine: " + engine.getStatus().modelRevision}
                    </small>
                </Popover>
              )}
              {pop === "settings" && (
                <Popover name="Settings" className="settings-panel" close={() => setPop("")}>
                    <div className="settings-head">
                      <b>Settings for this Space</b>
                      <div>
                        {(spacing.nodeDistance !== 1 ||
                          spacing.kingDistance !== 1) && (
                          <button
                            type="button"
                            className="settings-reset"
                            disabled={arranging}
                            onClick={placement.resetSpacing}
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
                        <span>Floating note distance</span>
                        <span className="setting-value">
                          {Math.round(spacing.nodeDistance * 100)}%
                        </span>
                      </span>
                      <input
                        type="range"
                        aria-label="Floating note distance"
                        disabled={arranging}
                        min="0.5"
                        max="2.5"
                        step="0.05"
                        value={spacing.nodeDistance}
                        onChange={(e) =>
                          placement.updateNodeDistance(parseFloat(e.target.value))
                        }
                      />
                      <small className="setting-hint">
                        Space between notes as they settle
                      </small>
                    </label>
                    <label className="setting-group">
                      <span className="setting-row">
                        <span>Pinned note distance</span>
                        <span className="setting-value">
                          {Math.round(spacing.kingDistance * 100)}%
                        </span>
                      </span>
                      <input
                        type="range"
                        disabled={arranging || !canPlace}
                        aria-label="Pinned note distance"
                        min="0.5"
                        max="2.5"
                        step="0.05"
                        value={spacing.kingDistance}
                        onChange={(e) =>
                          placement.updateKingDistance(parseFloat(e.target.value))
                        }
                      />
                      <small className="setting-hint">
                        Adjusting this rearranges pinned notes
                      </small>
                    </label>
                    <div className="erase-section">
                      <button
                        className="erase-trigger"
                        disabled={!ready || !documents.length || !!layoutError || !!warnings.length || autoPlacing}
                        onClick={() => {
                          setEraseError("");
                          eraseDialog.current?.showModal();
                        }}
                      >
                        <Trash2 size={14} /> Erase all notes in this Space…
                      </button>
                    </div>
                </Popover>
              )}
            </div>
          </section>
        </div>
        <button
          className="capture capture-action"
          disabled={!ready}
          onClick={newNote}
          aria-label="Write a note"
          aria-keyshortcuts="Meta+N Control+N"
        >
          Write a note… <kbd aria-hidden="true">⌘ N</kbd>
        </button>
        <dialog
          ref={eraseDialog}
          className="discard-note erase-dialog"
          aria-labelledby="erase-title"
          aria-describedby="erase-message"
          onCancel={(e) => { if (erasing) e.preventDefault(); }}
        >
          <h2 id="erase-title">Erase {documents.length === 1 ? "1 note" : `all ${documents.length} notes`} from “{space.name}”?</h2>
          <p id="erase-message">
            {isTauri() && navigator.userAgent.includes("Mac")
              ? "This moves the notes and their pin layout to Trash, including archived and filtered notes."
              : "This permanently deletes all notes and pins, including archived and filtered notes."}
            {originals.length > 0 && " This includes the original scratchpad lines behind numbered notes."}
            {" "}This won’t remove the Space or affect other Spaces. Unsaved drafts stay on this device.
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
        {(pop === "editor" || browsing) && (
          <Paper
            key={readerSession + ":" + selected}
            browsing={browsing}
            browse={() => {
              previousResultsTop.current = resultTop.current;
              setPop("note-search");
            }}
            canClose={canCloseNote}
            spaceName={space.name}
            dir={dir}
            folderIdentity={session.folderIdentity}
            recovery={recovery}
            links={links}
            notes={all}
            layout={layout}
            onArchive={!activeNote || readOnlyLayout || layoutError ? undefined : () => {
              cancelAutoPlace();
              const view = mapControls.current?.capture();
              if (!session.archive(selected, true)) return;
              setPop("");
              setRecovery(undefined);
              move({ kind: "open", id: "" });
              setFeedback({ text: "Note archived", change: "Archive", archive: { id: selected, view } });
            }}
            saveCopy={async (id, value) => {
              await write(id, value);
              notify("Saved a separate copy. Reload to see changes from disk.");
            }}
            reading={reader.current}
            navigate={(id, scroll) => {
              setRecovery(undefined);
              move(session.snapshot().active.some(note => note.id === selected)
                ? { kind: "follow", id, scroll } : { kind: "open", id });
            }}
            back={reader.past.length ? scroll => {
              setRecovery(undefined);
              move({ kind: "back", scroll });
            } : reader.current.query !== undefined ? () => {
              setResumeSearch(reader.current);
              move({ kind: "open", id: "" });
              setPop("search");
            } : undefined}
            forward={reader.future.length ? scroll => move({ kind: "forward", scroll }) : undefined}
            markdown={activeNote?.markdown ?? ""}
            isNew={!activeNote}
            isPinned={Boolean(
              !readOnlyLayout && layout.notes[selected]?.pinned,
            )}
            onUnpin={() => handleUnpinNote(selected)}
            save={async value => {
              await write(selected, value);
              setRecovery(undefined);
            }}
            close={destination => {
              setRecovery(undefined);
              move({ kind: "open", id: "" });
              if (typeof destination === "object") {
                keptDraft(destination.kept);
                setPop("");
                setFeedback(undefined);
              } else setPop(destination);
            }}
          />
        )}
        <dialog ref={reloadDialog} className="discard-note erase-dialog" aria-labelledby="reload-title">
          <h2 id="reload-title">Reload saved positions?</h2>
          <p>Unsaved pin and archive changes will be lost. Your Markdown notes will stay on disk.</p>
          <div>
            <button onClick={() => reloadDialog.current?.close()}>Cancel</button>
            <button onClick={() => reloadSpace()}>Reload</button>
          </div>
        </dialog>
        {notices.length > 0 && (
          <aside className="workspace-notice panel" role="alert">
            <div>
              <span>{notices[0]}</span>
              {legacyConflicts.length > 0 && <details>
                <summary>Review affected lines ({legacyConflicts.length})</summary>
                <p>These are the current lines on disk. Restore the earlier line order and reload to use the saved pins and archive.</p>
                {legacyConflicts.map(item => (
                  <p key={item.date + "-" + item.line}>
                    <b>{item.date}.md, line {item.line}</b>
                    {item.document && <span> · The map uses {item.document}</span>}
                    <br />{item.text}
                  </p>
                ))}
              </details>}
              {notices.length > 1 && <details>
                <summary>{notices.length - 1} more {notices.length === 2 ? "issue" : "issues"}</summary>
                {notices.slice(1).map(issue => <p key={issue}>{issue}</p>)}
              </details>}
            </div>
            {originals.some(line => line.unavailable) && <button onClick={() => setPop("journal")}>Review originals</button>}
            {layoutError && !readOnlyLayout && <button onClick={session.retryLayout}>Retry</button>}
            <button onClick={reload}>Reload</button>
          </aside>
        )}
        {!pop && !status && !notices.length && draftCount > 0 ? (
          <div className="savefeedback" role="status">
            {draftCount} unsaved {draftCount === 1 ? "draft" : "drafts"}
            <button onClick={reviewDraft} aria-label="Review next draft">Review</button>
          </div>
        ) : !optionsOpen && (status || (index.indexing && graph.nodes.length > 0)) && (
          <div className="savefeedback" role="status">
            {statusText || indexingMessage}
            {(status?.archive || status?.placement) && (
              <button ref={undoButton} onClick={undo} title="Undo (⌘Z)" aria-keyshortcuts="Meta+z Control+z">Undo</button>
            )}
          </div>
        )}
      </div>
      {pop === "shortcuts" && <ShortcutDialog close={() => setPop("")} />}
      {pop === "archive" && (
        <ReviewDialog notes={archived} close={() => setPop("")}
          choose={readOnlyLayout || layoutError ? undefined : note => restore(note.id)} />
      )}
      {pop === "journal" && (
        <ReviewDialog journal notes={originals} close={() => setPop("")}
          choose={line => {
            setRecovery(undefined);
            move({ kind: "copy", id: newNoteId(), text: line.text });
            setPop("editor");
          }} />
      )}
      {["spaces", "folder"].includes(pop) && (
        <SpaceDialog root={root} dir={dir} busy={switching} error={spaceError}
          folder={pop === "folder"} choose={switchSpace} close={() => setPop("")} />
      )}
    </main>
  );
}
if (isTauri()) document.documentElement.classList.add("native");
createRoot(document.getElementById("root")!).render(<App />);
