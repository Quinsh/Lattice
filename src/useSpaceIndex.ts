import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LatticeSemanticEngine, type AtomicNote, type Point, type SemanticGraphResult } from "./engine/semanticEngine";
import { WebWorkerEmbedder } from "./engine/embedder";
import { clearSemanticCache, loadSemanticCache, saveSemanticCache } from "./layoutStore";
import { type SpaceSession, message } from "./spaceSession";

const modelId = "Xenova/all-MiniLM-L6-v2";
const worker = new WebWorkerEmbedder(modelId);
type Graph = Pick<SemanticGraphResult, "nodes" | "edges" | "clusters" | "pinCandidates">;
const emptyGraph: Graph = { nodes: [], edges: [], clusters: [] };

// The engine and both queues belong to one mounted Space. Only the stateless
// inference worker is shared, so switching Spaces never mixes note indexes.
export function useSpaceIndex(session: SpaceSession) {
  const { dir } = session;
  const { active: notes, layout, ready } = session.snapshot();
  const [engine] = useState(() => new LatticeSemanticEngine({ modelId, deferLayout: true }, null, worker));
  const [result, setResult] = useState<{ graph: Graph; notes: AtomicNote[] }>();
  const [error, setError] = useState("");
  const [cacheError, setCacheError] = useState("");
  const [rebuilding, setRebuilding] = useState(false);
  const [revision, setRevision] = useState(0);
  const didLoadCache = useRef(false);
  const requestedRebuild = useRef(false);
  const jobs = useRef(Promise.resolve());
  const cacheWrites = useRef(Promise.resolve());
  const timer = useRef(0);
  const suspended = useRef(false);

  const writeCache = useCallback(() => {
    if (suspended.current) return;
    clearTimeout(timer.current);
    timer.current = 0;
    const snapshot = engine.snapshotCache();
    cacheWrites.current = cacheWrites.current.then(async () => {
      try {
        await saveSemanticCache(dir, snapshot);
        setCacheError("");
      } catch {
        setCacheError("The search cache couldn’t be saved. Your notes are safe.");
      }
    });
  }, [dir, engine]);

  // Coalesce the index and immediate measured settlement into one disk write.
  const scheduleCache = useCallback(() => {
    if (!suspended.current && !timer.current) timer.current = window.setTimeout(writeCache, 100);
  }, [writeCache]);

  const flushCache = useCallback(async () => {
    if (timer.current) writeCache();
    await cacheWrites.current;
  }, [writeCache]);

  useEffect(() => {
    const flush = () => { if (document.hidden) void flushCache(); };
    document.addEventListener("visibilitychange", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      clearTimeout(timer.current);
    };
  }, [flushCache]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    // Skip superseded snapshots, serialize the rest. A rebuild is sticky until
    // the newest set of notes has been processed, even across rapid saves.
    jobs.current = jobs.current.then(async () => {
      if (signal.aborted || suspended.current) return;
      const rebuild = requestedRebuild.current;
      if (!didLoadCache.current) {
        if (!rebuild && notes.length) {
          try {
            engine.loadCache(await loadSemanticCache(dir));
          } catch {
            engine.loadCache(null);
          }
        }
        didLoadCache.current = true;
      }
      if (signal.aborted || suspended.current) return;
      const latest = session.snapshot().layout;
      const graph = !notes.length ? emptyGraph : rebuild
        ? await engine.rebuildCache(notes, latest, signal)
        : await engine.processNotes(notes, latest, signal);
      if (signal.aborted || suspended.current) return;
      requestedRebuild.current = false;
      setResult({ graph, notes });
      setRebuilding(false);
      if (notes.length) scheduleCache();
      else if (result?.notes.length) {
        clearTimeout(timer.current);
        timer.current = 0;
        cacheWrites.current = cacheWrites.current.then(() => clearSemanticCache(dir)).catch(() => {});
      }
    }).catch(reason => {
      if (signal.aborted || suspended.current) return;
      setError(message(reason));
      setRebuilding(false);
      // Keep all authored content accessible if derived data fails.
      setResult({ graph: { ...emptyGraph, nodes: notes }, notes });
    });
    return () => controller.abort();
  }, [ready, notes, revision, session, dir, engine, scheduleCache]);

  const graph = useMemo(() => {
    const source = result?.graph ?? emptyGraph;
    // An earlier index job may finish after a drag or unpin. Read final pin
    // state from the authored layout, never from an asynchronous result.
    return {
      ...source,
      nodes: source.nodes.filter(note => !layout.notes[note.id]?.archivedAt).map(note => {
        const rec = layout.notes[note.id];
        if (rec?.pinned) return { ...note, pinned: true, position: { x: rec.x!, y: rec.y! } };
        return note.pinned ? { ...note, pinned: false } : note;
      }),
    };
  }, [result, layout]);

  const settled = useCallback((positions: Record<string, Point>) => {
    if (suspended.current || error || result?.notes !== session.snapshot().active) return;
    engine.updateAutoPositions(positions, session.snapshot().layout);
    scheduleCache();
  }, [session, engine, result, scheduleCache, error]);

  function rebuild() {
    if (!ready || rebuilding || suspended.current) return;
    requestedRebuild.current = true;
    setRebuilding(true);
    setRevision(n => n + 1);
  }

  async function erase() {
    suspended.current = true;
    clearTimeout(timer.current);
    timer.current = 0;
    try {
      await cacheWrites.current;
      await session.erase();
      // Old index work can finish but can no longer publish or enqueue writes.
      await clearSemanticCache(dir).catch(() => {});
    } catch (reason) {
      suspended.current = false;
      setRevision(n => n + 1);
      throw reason;
    }
  }

  const indexing = ready && (result?.notes !== notes || rebuilding);
  return { graph, engine, settled, flushCache, indexing, rebuilding, rebuild, error, cacheError, erase };
}
