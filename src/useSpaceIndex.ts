import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LatticeSemanticEngine, type AtomicNote, type Point, type SemanticGraphResult } from "./engine/semanticEngine";
import { WebWorkerEmbedder } from "./engine/embedder";
import { createWikilinkIndex } from "./engine/wikilinks";
import { BACKGROUND_LAYOUT_SIZE } from "./engine/settleLayout";
import { clearSemanticCache, loadSemanticCache, saveSemanticCache } from "./layoutStore";
import { type SpaceSession, message } from "./spaceSession";
import { queueCacheUpdate, waitForCache } from "./cacheQueue";

const modelId = "Xenova/all-MiniLM-L6-v2";
const worker = new WebWorkerEmbedder(modelId);
type Graph = Pick<SemanticGraphResult, "nodes" | "edges" | "clusters" | "pinCandidates"> &
  Partial<Pick<SemanticGraphResult, "modelRevision">>;
const emptyGraph: Graph = { nodes: [], edges: [], clusters: [] };

// The engine and both queues belong to one mounted Space. Only the stateless
// inference worker is shared, so switching Spaces never mixes note indexes.
export function useSpaceIndex(session: SpaceSession) {
  const { dir } = session;
  const { active: notes, archived, layout, ready } = session.snapshot();
  const links = useMemo(() => createWikilinkIndex(notes, archived), [notes, archived]);
  const [engine] = useState(() => new LatticeSemanticEngine({ modelId, deferLayout: true }, null, worker));
  const [result, setResult] = useState<{ graph: Graph; notes: AtomicNote[]; warming?: boolean }>();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [cacheError, setCacheError] = useState("");
  const [rebuilding, setRebuilding] = useState(false);
  const [revision, setRevision] = useState(0);
  const didLoadCache = useRef(false);
  const requestedRebuild = useRef<symbol | undefined>(undefined);
  const jobs = useRef(Promise.resolve());
  const cacheWrites = useRef(Promise.resolve());
  const savedVersion = useRef(0);
  const timer = useRef(0);
  const suspended = useRef(false);

  const writeCache = useCallback(() => {
    if (suspended.current) return;
    clearTimeout(timer.current);
    timer.current = 0;
    const version = engine.cacheVersion;
    if (version === savedVersion.current) return;
    const snapshot = engine.snapshotCache();
    cacheWrites.current = queueCacheUpdate(session.folderIdentity ?? dir, async () => {
      if (version === savedVersion.current) return;
      try {
        await saveSemanticCache(dir, snapshot);
        savedVersion.current = version;
        setCacheError("");
      } catch {
        setCacheError("The search cache couldn’t be saved. Your notes are safe.");
      }
    });
  }, [dir, engine, session]);

  // Let a large measured layout finish before serializing thousands of
  // vectors twice. A switch, close or long-running solve still flushes it.
  const scheduleCache = useCallback((awaitLayout = false) => {
    if (suspended.current || savedVersion.current === engine.cacheVersion) return;
    if (timer.current && awaitLayout) return;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(writeCache, awaitLayout ? 5000 : 100);
  }, [writeCache, engine]);

  const flushCache = useCallback(async () => {
    if (timer.current) writeCache();
    await waitForCache(cacheWrites.current, 750);
  }, [writeCache]);

  useEffect(() => {
    const flush = () => { if (document.hidden) void flushCache(); };
    document.addEventListener("visibilitychange", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      clearTimeout(timer.current);
    };
  }, [flushCache]);

  useEffect(() => worker.onBackendFailure(() => {
    if (suspended.current || !session.snapshot().active.length) return;
    // Keep the currently displayed graph until all fallback vectors agree.
    // The input is still usable for literal search while restaging.
    setRebuilding(true);
    setRevision(previous => previous + 1);
  }), [session]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    setProgress("");
    let updated = 0;
    // Skip superseded snapshots, serialize the rest. A rebuild is sticky until
    // the newest set of notes has been processed, even across rapid saves.
    jobs.current = jobs.current.then(async () => {
      if (signal.aborted || suspended.current) return;
      const rebuild = requestedRebuild.current;
      const opening = !didLoadCache.current;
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
      const stale = () => signal.aborted || suspended.current || notes !== session.snapshot().active;
      engine.onProgress = (completed, total) => {
        if (stale() || total < 10 || performance.now() - updated < 250) return;
        updated = performance.now();
        setProgress(`${completed} of ${total}`);
      };

      // Only validated same-model caches can be read before the local model is
      // ready. Search remains literal during warm-up. Failed startup restages
      // the entire index on the fallback, never mixing vector spaces.
      const restore = opening && !rebuild && notes.length
        ? engine.restoreNotes(notes, latest, signal, links) : undefined;
      let graph: Graph;
      if (restore) {
        const started = worker.ensureInitialized();
        graph = await restore;
        if (stale()) return;
        setResult({ graph, notes, warming: true });
        const neural = await started;
        if (stale()) return;
        if (!neural) graph = await engine.processNotes(notes, session.snapshot().layout, signal, links);
      } else {
        graph = !notes.length ? emptyGraph : rebuild
          ? await engine.rebuildCache(notes, latest, signal, rebuild, links)
          : await engine.processNotes(notes, latest, signal, links);
      }
      if (stale()) return;
      requestedRebuild.current = undefined;
      setResult({ graph, notes });
      setProgress("");
      setRebuilding(false);
      if (notes.length) scheduleCache(notes.length >= BACKGROUND_LAYOUT_SIZE);
      else if (result?.notes.length) {
        clearTimeout(timer.current);
        timer.current = 0;
        cacheWrites.current = queueCacheUpdate(session.folderIdentity ?? dir, () => clearSemanticCache(dir));
        savedVersion.current = -1;
      }
    }).catch(reason => {
      if (signal.aborted || suspended.current) return;
      setError(message(reason));
      setRebuilding(false);
      // Keep all authored content accessible if derived data fails.
      setResult({ graph: { ...emptyGraph, nodes: notes }, notes });
    });
    return () => {
      controller.abort();
      engine.onProgress = undefined;
    };
  }, [ready, notes, links, revision, session, dir, engine, scheduleCache]);

  // Let the first graph hydrate a saved Space. Once open, never make a save
  // wait on inference to change the cards, task filters or active membership.
  const pending = result && result.notes !== notes ? notes : undefined;
  const source = result?.graph ?? emptyGraph;
  const graph = useMemo(() => {
    let { nodes, edges } = source;
    if (pending) {
      const indexed = new Map(nodes.map(n => [n.id, n]));
      const current = new Set<string>();
      nodes = pending.map(note => {
        const prior = indexed.get(note.id);
        if (prior && prior.markdown === note.markdown) {
          current.add(note.id);
          return prior;
        }
        return {
          ...note, position: prior?.position, clusterId: prior?.clusterId,
          captureOrder: layout.notes[note.id]?.captureOrder, embeddingPending: true,
        };
      });
      // A third note can make an old link ambiguous while both endpoints
      // remain unchanged. Drop stale explicit threads during inference too.
      edges = edges.filter(e => current.has(e.source) && current.has(e.target) &&
        (e.evidence?.kind !== "wikilink" || links.reference(e.source, e.target) || links.reference(e.target, e.source)));
    }
    // An earlier index job may finish after a drag or unpin. Read final pin
    // state from the authored layout, never from an asynchronous result.
    return {
      ...source, edges,
      nodes: nodes.map(note => {
        const rec = layout.notes[note.id];
        if (rec?.pinned) return { ...note, pinned: true, position: { x: rec.x!, y: rec.y! } };
        return note.pinned ? { ...note, pinned: false } : note;
      }),
    };
  }, [source, layout, pending, links]);

  const settled = useCallback((positions: Record<string, Point>) => {
    if (suspended.current || error || result?.notes !== session.snapshot().active) return;
    engine.updateAutoPositions(positions, session.snapshot().layout);
    scheduleCache();
  }, [session, engine, result, scheduleCache, error]);

  function rebuild() {
    if (!ready || rebuilding || suspended.current) return;
    requestedRebuild.current = Symbol();
    setRebuilding(true);
    setRevision(n => n + 1);
  }

  async function erase() {
    suspended.current = true;
    clearTimeout(timer.current);
    timer.current = 0;
    try {
      await session.erase();
      // Old index work can finish but can no longer publish or enqueue writes.
      const clear = queueCacheUpdate(session.folderIdentity ?? dir, () => clearSemanticCache(dir));
      await waitForCache(clear, 750);
    } catch (reason) {
      suspended.current = false;
      setRevision(n => n + 1);
      throw reason;
    }
  }

  const warming = result?.notes === notes && !!result.warming;
  const indexing = ready && (result?.notes !== notes || rebuilding || warming);
  return { graph, links, engine, settled, flushCache, indexing, progress, warming, rebuilding, rebuild, error, cacheError, erase };
}
