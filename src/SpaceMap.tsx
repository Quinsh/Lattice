import {
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AtomicNote,
  AutoPlaceRequest,
  SemanticEdge,
  PinCandidates,
  TopicCluster,
} from "./engine/semanticEngine";
import {
  SpaceSimulation,
  seedCloud,
  resolvePairwiseCollisions,
  resolvePinGravity,
  type PinWinners,
  type PhysicsCardNode,
  type PhysicsEdge,
  type PhysicsOptions,
} from "./engine/physics2d";
import { BACKGROUND_LAYOUT_SIZE, settleLayout } from "./engine/settleLayout";
import { cardBounds, cardSize, estimateCardDimensions } from "./cards";
import { adjacentCard, cameraBetween, frameNote, fullScale, zoomAt, zoomAtCard, type Camera, type Size } from "./camera";
import { useSpaceCamera } from "./useSpaceCamera";
import { cardPreview } from "./cardPreview";
import {
  createStars,
  advanceStar,
  animateStars,
  createCurrent,
  wrap,
} from "./stars";

export type MapControls = { zoom: (direction: 1 | -1) => void };

type MapProps = {
  controls: React.Ref<MapControls>;
  dir: string;
  clusters: TopicCluster[];
  notes: AtomicNote[]; // Visible cards, in DOM order
  allNotes: AtomicNote[]; // The active Space, including filtered-out cards
  layoutReadOnly: boolean;
  arranging: boolean;
  onArranging: (active: boolean) => void;
  onDragStart?: () => void;
  onAutoPlaceCancelled: () => void;
  emptySpace: boolean;
  edges: SemanticEdge[];
  pinCandidates?: PinCandidates;
  selected: string;
  preview?: AtomicNote;
  panelLeft?: number;
  grid: boolean;
  stars: boolean;
  reset: number;
  nodeDistance?: number;
  kingDistance?: number;
  pick: (n: AtomicNote) => void;
  onPinNote?: (id: string, date: string, x: number, y: number) => void;
  onUnpinNote?: (id: string) => void;
  onPositionsSettled?: (positions: Record<string, { x: number; y: number }>) => void;
  autoPlaceRequest?: AutoPlaceRequest | null;
  onKingAutoPlaceSettled?: (
    kingUpdates: Array<{ id: string; date: string; x: number; y: number }>,
    autoPositions: Record<string, { x: number; y: number }>,
  ) => void;
};

type PlanePos = { x: number; y: number };
const DRAG_THRESHOLD_PX = 5;

function measureCards(nodes: AtomicNote[], list: HTMLDivElement | null) {
  const buttons = list?.children;
  const dims = new Map<string, { width: number; height: number }>();
  nodes.forEach((note, i) => {
    const el = buttons?.[i] as HTMLButtonElement | undefined;
    dims.set(note.id, el?.offsetWidth && el.offsetHeight
      ? { width: el.offsetWidth / fullScale, height: el.offsetHeight / fullScale }
      : estimateCardDimensions(note.previewText ?? note.text));
  });
  return dims;
}

function reducedMotion() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function Sky({
  size,
  enabled,
  pan,
}: {
  size: Size;
  enabled: boolean;
  pan: PlanePos;
}) {
  const dust = useRef<HTMLCanvasElement>(null);
  const panRef = useRef(pan);
  panRef.current = pan;
  useEffect(() => {
    const canvas = dust.current!,
      ctx = canvas.getContext("2d")!,
      { w, h } = size,
      d = devicePixelRatio;
    canvas.width = Math.round(w * d);
    canvas.height = Math.round(h * d);
    if (!enabled || !w || !h) return;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    const stars = createStars(Math.ceil((w * h) / 9200));
    const current = createCurrent();
    return animateStars((time, dt) => {
      const flow = current(time, dt);
      ctx.clearRect(0, 0, w, h);
      for (const star of stars) {
        advanceStar(star, flow, dt, w, h);
        const parallax = 0.12 + 0.22 * star.depth;
        const x = wrap(w * star.x + star.dx + panRef.current.x * parallax, w);
        const y = wrap(h * star.y + star.dy + panRef.current.y * parallax, h);
        ctx.fillStyle = `rgba(235,237,244,${0.18 + 0.53 * star.depth})`;
        ctx.beginPath();
        ctx.arc(x, y, 0.45 + 0.6 * star.depth, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }, [size, enabled]);
  return <canvas ref={dust} aria-hidden="true" />;
}

// Only this layer re-renders on animation frames. Its children keep their
// world coordinates, and the simulation never receives a search event.
function CameraLayer(p: {
  size: Size;
  base: Camera;
  manual: Camera | null;
  reset: number;
  current: React.RefObject<Camera>;
  stars: boolean;
  grid: boolean;
  previewId?: string;
  previewPos?: PlanePos;
  previewCard: React.RefObject<HTMLButtonElement | null>;
  panelLeft?: number;
  children: React.ReactNode;
}) {
  const { size, base, previewId, previewPos, panelLeft } = p;
  const [view, setView] = useState<Camera | null>(null);
  const destination = useRef(base);
  const frame = useRef(0);
  const previous = useRef({ previewId, manual: p.manual, reset: p.reset });

  useLayoutEffect(() => {
    const card = p.previewCard.current;
    destination.current = card && previewPos && panelLeft !== undefined
      ? frameNote(previewPos, { w: card.offsetWidth, h: card.offsetHeight }, size, panelLeft)
      : base;
    // Follow a card that is still settling without restarting the transition.
    if (!frame.current && previewId) setView(destination.current);
  }, [base, previewId, previewPos, panelLeft, size, p.previewCard]);

  useLayoutEffect(() => {
    const prev = previous.current;
    previous.current = { previewId, manual: p.manual, reset: p.reset };
    const interrupted = p.manual !== prev.manual || p.reset !== prev.reset;
    const from = p.current.current;
    const to = destination.current;
    if ((!previewId && !prev.previewId) || interrupted ||
        matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setView(previewId ? to : null);
      return;
    }

    const distance = Math.hypot(from.x - to.x, from.y - to.y) * fullScale * from.zoom;
    const duration = 300 + Math.min(270, distance * 0.16);
    const start = performance.now();
    setView(from);
    const tick = (now: number) => {
      const t = (now - start) / duration;
      if (t >= 1) {
        frame.current = 0;
        setView(previewId ? destination.current : null);
        return;
      }
      setView(cameraBetween(from, destination.current, t, size));
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [previewId, panelLeft, size, p.manual, p.reset, p.current]);

  const camera = view ?? base;
  useLayoutEffect(() => { p.current.current = camera; }, [p.current, camera]);
  const scale = camera.zoom * fullScale;
  const offset = { x: -camera.x * scale, y: camera.y * scale };
  const gridSize = 64 * Math.pow(2, Math.log2(camera.zoom) % 1);
  return (
    <>
      <Sky size={size} enabled={p.stars} pan={offset} />
      {p.grid && (
        <div className="space-grid" style={{
          backgroundSize: `${gridSize}px ${gridSize}px`,
          backgroundPosition: `${size.w / 2 + offset.x}px ${size.h / 2 + offset.y}px`,
        }} />
      )}
      <div className="space-viewport">
        <div className="space-content" style={{
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${camera.zoom})`,
        }}>
          {p.children}
        </div>
      </div>
    </>
  );
}

export default function SpaceMap(p: MapProps) {
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 960, h: 640 });
  const pan = useRef<{ x: number; y: number; camera: Camera } | null>(null);
  const [hover, setHover] = useState("");
  const [draggingId, setDraggingId] = useState("");
  const [releasedGraph, setReleasedGraph] = useState(0);
  const [settlingIds, setSettlingIds] = useState<Set<string>>(() => new Set());
  const [activeKingEdges, setActiveKingEdges] = useState<SemanticEdge[]>([]);
  const cardList = useRef<HTMLDivElement>(null);
  const previewCard = useRef<HTMLButtonElement>(null);
  // A search preview adds one temporary DOM card without changing the fit or solver.
  const displayed = useMemo(() => {
    const note = p.preview;
    return note && !p.notes.some((n) => n.id === note.id) ? [...p.notes, note] : p.notes;
  }, [p.notes, p.preview]);
  const previews = useMemo(
    () => displayed.map((n) => cardPreview(n.previewText ?? n.text)),
    [displayed],
  );

  const [positions, setPositions] = useState<Record<string, PlanePos>>({});
  const livePositionsRef = useRef<Map<string, PlanePos>>(new Map());
  const { manual, setManual, restore: restoreCamera } = useSpaceCamera(p.dir, p.reset, size, livePositionsRef);
  const liveVelocitiesRef = useRef<Map<string, { vx: number; vy: number }>>(
    new Map(),
  );
  const measuredDimsRef = useRef<Map<string, { width: number; height: number }>>(
    new Map(),
  );
  const prevNoteSnapshotRef = useRef<
    Map<string, { text: string; pinned: boolean; x: number; y: number }>
  >(new Map());
  const prevEdgeKeyRef = useRef<string>("");
  const previousGraph = useRef<(
    Pick<MapProps, "allNotes" | "edges" | "pinCandidates" | "layoutReadOnly"> & { winners: PinWinners }
  ) | null>(null);
  const beforeAutoPlace = useRef<Map<string, PlanePos> | null>(null);
  const hasMountedRef = useRef<boolean>(false);
  const simFrameRef = useRef<number>(0);
  const cancelJob = useRef<(() => void) | undefined>(undefined);
  const { arranging, onArranging: setArranging } = p;
  const pendingMotion = useRef<Set<string> | "all" | null>(null);
  const resumeMotion = useRef<(() => void) | null>(null);
  const settleFadeTimerRef = useRef<number>(0);
  const handledAutoPlaceSeqRef = useRef<number>(0);
  const kingSimActiveRef = useRef<boolean>(false);
  const prevNodeDistanceRef = useRef<number>(p.nodeDistance ?? 1);
  // Fit measured, live positions until the user takes control of the camera.
  const fitted = useMemo(() => {
    if (!p.notes.length) return { x: 0, y: 0, zoom: 1 };
    const bounds = cardBounds(p.notes.map((note) => ({
      ...note,
      position: positions[note.id] ?? note.position ?? { x: 0, y: 0 },
      ...(measuredDimsRef.current.get(note.id) ??
        estimateCardDimensions(note.previewText ?? note.text)),
    })), 28);
    return {
      x: bounds.x,
      y: bounds.y,
      zoom: Math.min(
        1,
        Math.max(1, size.w - 48) / (bounds.width * fullScale),
        Math.max(1, size.h - 136) / (bounds.height * fullScale),
      ),
    };
  }, [p.notes, positions, size]);
  const cameraRef = useRef<Camera>(fitted);
  const spawnCenterRef = useRef<PlanePos>(fitted);
  spawnCenterRef.current = manual ?? fitted;

  useLayoutEffect(() => {
    // A cached Space can mount before ResizeObserver's first callback.
    // Validate its restored view against the actual window from frame one.
    const el = area.current!;
    const resize = (w: number, h: number) => {
      if (w && h) setSize(prev => prev.w === w && prev.h === h ? prev : { w, h });
    };
    resize(el.clientWidth, el.clientHeight);
    const observer = new ResizeObserver(([entry]) => {
      resize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = area.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      if (!hasMountedRef.current || dragRef.current || pan.current) return;
      const rect = el.getBoundingClientRect();
      const dx = event.clientX - rect.left - rect.width / 2;
      const dy = event.clientY - rect.top - rect.height / 2;
      const current = cameraRef.current;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const delta = event.deltaY * unit;
      setManual(prev => zoomAt(prev ?? current, dx, dy, delta, fitted.zoom));
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [fitted]);

  const dragRef = useRef<{
    id: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
    startedOnPin: boolean;
    lastX: number;
    lastY: number;
    sim: SpaceSimulation | null;
    snapshot?: Map<string, PlanePos>;
    graphDeferred?: boolean;
    lastFrameTime: number;
    simFrame: number;
  } | null>(null);
  const suppressClickIdRef = useRef<string>("");
  useImperativeHandle(p.controls, () => ({
    zoom(direction) {
      if (!hasMountedRef.current || dragRef.current || pan.current || !p.notes.length) return;
      const current = cameraRef.current;
      const focus = document.activeElement;
      const card = focus instanceof HTMLButtonElement && focus.parentElement === cardList.current &&
        focus.matches(":focus-visible") ? focus : undefined;
      const pos = card && livePositionsRef.current.get(card.dataset.noteId!);
      const bounds = card && { w: card.offsetWidth, h: card.offsetHeight };
      setManual(prev => pos && bounds
        ? zoomAtCard(prev ?? current, pos, bounds, size, -100 * direction, fitted.zoom)
        : zoomAt(prev ?? current, 0, 0, -100 * direction, fitted.zoom));
    },
  }), [fitted.zoom, p.notes.length, setManual, size]);

  const edges = p.edges;

  useLayoutEffect(() => {
    return () => {
      stopMotion();
      clearTimeout(settleFadeTimerRef.current);
      if (dragRef.current) {
        cancelAnimationFrame(dragRef.current.simFrame);
      }
    };
  }, []);

  function stopMotion() {
    cancelAnimationFrame(simFrameRef.current);
    cancelJob.current?.();
    cancelJob.current = undefined;
  }

  function restorePositions(snapshot: Map<string, PlanePos>) {
    livePositionsRef.current = snapshot;
    liveVelocitiesRef.current.clear();
    setPositions(Object.fromEntries(snapshot));
  }

  function cancelAutoPlace() {
    if (!kingSimActiveRef.current) return;
    kingSimActiveRef.current = false;
    stopMotion();
    clearTimeout(settleFadeTimerRef.current);
    setActiveKingEdges([]);
    setSettlingIds(new Set());
    if (beforeAutoPlace.current) restorePositions(beforeAutoPlace.current);
    beforeAutoPlace.current = null;
    resumeMotion.current?.();
    p.onAutoPlaceCancelled();
  }

  function endDrag(drag: NonNullable<typeof dragRef.current>) {
    dragRef.current = null;
    cancelAnimationFrame(drag.simFrame);
    setDraggingId("");
    if (drag.graphDeferred) setReleasedGraph(v => v + 1);
  }

  function cancelDrag(pointerId?: number) {
    const drag = dragRef.current;
    if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) return;
    endDrag(drag);
    if (drag.snapshot) {
      suppressClickIdRef.current = drag.id;
      restorePositions(drag.snapshot);
      resumeMotion.current?.();
    }
  }

  function commitPositions(nodes: PhysicsCardNode[], settled: boolean) {
    const next: Record<string, PlanePos> = {};
    const autoOnly: Record<string, PlanePos> = {};
    for (const n of nodes) {
      const pos = settled && !n.pinned
        ? { x: Math.round(n.x * 100) / 100, y: Math.round(n.y * 100) / 100 }
        : { x: n.x, y: n.y };
      next[n.id] = pos;
      livePositionsRef.current.set(n.id, pos);
      liveVelocitiesRef.current.set(n.id, settled || n.pinned
        ? { vx: 0, vy: 0 }
        : { vx: n.vx ?? 0, vy: n.vy ?? 0 });
      if (settled && !n.pinned) autoOnly[n.id] = pos;
    }
    setPositions(next);
    if (settled) {
      hasMountedRef.current = true;
      setArranging(false);
      restoreCamera();
      pendingMotion.current = null;
      resumeMotion.current = null;
      p.onPositionsSettled?.(autoOnly);
    }
  }

  function startSimulation(
    nodes: PhysicsCardNode[],
    options: PhysicsOptions,
    onAutoPlace?: (nodes: PhysicsCardNode[]) => void,
  ) {
    if (options.mode !== "instant") return new SpaceSimulation(nodes, edges, options);

    const done = onAutoPlace ?? ((next: PhysicsCardNode[]) => commitPositions(next, true));
    if (nodes.length < BACKGROUND_LAYOUT_SIZE) {
      done(new SpaceSimulation(nodes, edges, options).settleAll());
      return;
    }

    const { pinCandidates, ...config } = options;
    config.pinWinners ??= resolvePinGravity(nodes, edges, pinCandidates).winners;
    const weight = ({ source, target, similarity }: PhysicsEdge) => ({ source, target, similarity });
    const weights = edges.map(weight);
    if (config.kingAutoPlace) {
      const kings = config.kingAutoPlace;
      config.kingAutoPlace = { ...kings, kingEdges: kings.kingEdges.map(weight) };
    }
    const run = () => {
      cancelJob.current = settleLayout({ nodes, edges: weights, options: config }, next => {
        cancelJob.current = undefined;
        done(next);
      });
    };
    if (!onAutoPlace) {
      // A drag can interrupt this work. Escape should resume the previous
      // solve from the same snapshot, without keeping its old worker alive.
      pendingMotion.current = options.activeIds ?? "all";
      resumeMotion.current = run;
      if (!hasMountedRef.current) setArranging(true);
    }
    run();
  }

  // Drags and Auto place temporarily take ownership of the frame loop.
  // Cancelling restores the previous simulation as well as card positions.
  function animateFloating(sim: SpaceSimulation) {
    let lastFrameTime = performance.now();
    const animate = (now: number) => {
      const dtScale = Math.min(2, Math.max(.25, (now - lastFrameTime) / 16.667));
      lastFrameTime = now;
      sim.step(dtScale);
      commitPositions(sim.nodes, sim.settled);
      if (sim.settled) {
        settleFadeTimerRef.current = window.setTimeout(() => setSettlingIds(new Set()), 1400);
      } else simFrameRef.current = requestAnimationFrame(animate);
    };
    resumeMotion.current = () => {
      lastFrameTime = performance.now();
      simFrameRef.current = requestAnimationFrame(animate);
    };
    resumeMotion.current();
  }

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const drag = dragRef.current;
      if (!drag?.moved) return;
      event.preventDefault();
      cancelDrag();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);

  // Filtering affects drawing and fit only. Keep every active card in the
  // simulation, including hidden pins and the space occupied by hidden cards.
  useLayoutEffect(() => {
    // A worker can finish between pointerdown and the first move, or while
    // the drag owns the frame loop. Reconcile the newest graph on release.
    const drag = dragRef.current;
    if (drag && !p.layoutReadOnly && p.notes.some(n => n.id === drag.id)) {
      drag.graphDeferred = true;
      return;
    }
    const dims = measureCards(p.notes, cardList.current);
    const prevGraph = previousGraph.current;
    if (prevGraph?.allNotes === p.allNotes && p.allNotes.length && prevGraph.edges === edges &&
        prevGraph.pinCandidates === p.pinCandidates && prevGraph.layoutReadOnly === p.layoutReadOnly &&
        p.notes.every(n => {
          const next = dims.get(n.id)!;
          const old = measuredDimsRef.current.get(n.id);
          return old?.width === next.width && old.height === next.height;
        })) {
      if (dragRef.current && !p.notes.some(n => n.id === dragRef.current?.id)) cancelDrag();
      return;
    }
    const provisional = p.allNotes.some(n => n.embeddingPending);
    const { winners, changedFollowers: changed } = provisional && prevGraph
      ? { winners: prevGraph.winners, changedFollowers: new Set<string>() }
      : resolvePinGravity(
          p.allNotes, edges, p.pinCandidates, prevGraph?.allNotes.length ? prevGraph.winners : undefined,
        );
    previousGraph.current = {
      allNotes: p.allNotes, edges, pinCandidates: p.pinCandidates, layoutReadOnly: p.layoutReadOnly, winners,
    };
    resumeMotion.current = null;
    cancelAutoPlace();
    cancelDrag();
    stopMotion();
    clearTimeout(settleFadeTimerRef.current);
    setSettlingIds(new Set());
    setActiveKingEdges([]);

    const allIds = new Set(p.allNotes.map(n => n.id));
    for (const id of livePositionsRef.current.keys()) {
      if (!allIds.has(id)) {
        livePositionsRef.current.delete(id);
        liveVelocitiesRef.current.delete(id);
      }
    }
    if (!p.allNotes.length) {
      // First capture in an empty Space should use the current framing.
      if (p.emptySpace) hasMountedRef.current = true;
      setArranging(false);
      pendingMotion.current = null;
      measuredDimsRef.current.clear();
      prevNoteSnapshotRef.current.clear();
      prevEdgeKeyRef.current = "";
      setPositions({});
      return;
    }

    const initial = !hasMountedRef.current;
    // A save during the very first layout supersedes its geometry. Wait
    // for matching weights instead of showing a stack of unplaced cards.
    if (initial && provisional) return;
    const previous = prevNoteSnapshotRef.current;
    // A rapid second edit must not freeze cards still traveling toward
    // a changed pin, or stop the first edit's neighborhood mid-flight.
    const pending = pendingMotion.current;
    if (pending instanceof Set) for (const id of pending) changed.add(id);
    const snapshot = new Map<string, {text: string; pinned: boolean; x: number; y: number}>();
    let pinsChanged = pending === "all";
    let membershipChanged = p.allNotes.length !== previous.size;
    const physicsNodes: PhysicsCardNode[] = [];
    const placed: PhysicsCardNode[] = [];
    const incoming: PhysicsCardNode[] = [];
    for (const n of p.allNotes) {
      const prev = previous.get(n.id);
      const live = livePositionsRef.current.get(n.id);
      const pinned = Boolean(n.pinned);
      const pos = pinned ? n.position : live ?? n.position;
      const x = pos?.x ?? 0, y = pos?.y ?? 0;
      const text = n.previewText ?? n.text;
      if (!dims.has(n.id)) {
        // Reuse the last actual size. Only cards created or edited while
        // hidden need an estimate, corrected when they reappear.
        const known = prev?.text === text && measuredDimsRef.current.get(n.id);
        dims.set(n.id, known || estimateCardDimensions(text));
      }
      const justReleased = prev?.pinned && !pinned;
      if (!prev) membershipChanged = true;
      const needsLayout = initial ? n.layoutChanged || !pos
        : !prev ? !pos || pinned
        : prev.text !== text || prev.pinned !== pinned ||
          (pinned && (prev.x !== x || prev.y !== y));
      if (needsLayout || n.embeddingPending) {
        changed.add(n.id);
        if (pinned || justReleased) pinsChanged = true;
      }
      snapshot.set(n.id, {text, pinned, x, y});
      const velocity = liveVelocitiesRef.current.get(n.id);
      const node: PhysicsCardNode = {
        id: n.id, x, y, ...dims.get(n.id)!, pinned,
        vx: pinned ? 0 : velocity?.vx ?? 0, vy: pinned ? 0 : velocity?.vy ?? 0,
        hasSavedPosition: Boolean(pos), isNew: !pos || justReleased,
        savedX: pos?.x, savedY: pos?.y,
      };
      physicsNodes.push(node);
      if (!initial && !pos) incoming.push(node);
      else placed.push(node);
    }
    for (const [id, n] of previous) {
      if (n.pinned && !snapshot.has(id)) pinsChanged = true;
    }
    measuredDimsRef.current = dims;
    prevNoteSnapshotRef.current = snapshot;

    const edgeKey = edges.map(e => e.source + ":" + e.target + ":" + e.similarity).join("|");
    const linksChanged = edgeKey !== prevEdgeKeyRef.current;
    prevEdgeKeyRef.current = edgeKey;
    if (!pinsChanged && !changed.size && (initial || membershipChanged || !linksChanged)) {
      // Changing filters or reopening a settled Space should preserve spatial
      // memory. Only repair actual collisions, e.g. after a font change.
      commitPositions(resolvePairwiseCollisions(physicsNodes, undefined, 1), true);
      return;
    }

    if (initial || incoming.length > 1) {
      seedCloud(physicsNodes, edges, p.nodeDistance);
    } else if (incoming.length) {
      // Spawn by the current view center, toward the least crowded side.
      const node = incoming[0];
      const center = spawnCenterRef.current;
      node.x = center.x;
      node.y = center.y;
      let best = -Infinity;
      for (let k = 0; k < 8 && placed.length; k++) {
        const angle = k * Math.PI / 4;
        const x = center.x + 34 * Math.cos(angle), y = center.y + 34 * Math.sin(angle);
        let distance = Infinity;
        for (const other of placed) {
          distance = Math.min(distance, (other.x - x) ** 2 + (other.y - y) ** 2);
        }
        if (distance > best) {
          node.x = x;
          node.y = y;
          best = distance;
        }
      }
      node.savedX = node.x;
      node.savedY = node.y;
    }

    // Physical pin changes wake every floating note. Other edits wake the
    // edited cards, reassigned followers and their local neighborhoods.
    const activeIds = !initial && !pinsChanged && changed.size ? changed : undefined;
    if (provisional) {
      // Place new cards without moving settled ones or applying outdated
      // forces. Carry all affected IDs forward to the matching graph.
      pendingMotion.current = activeIds ?? "all";
      const staged = incoming.length
        ? resolvePairwiseCollisions(physicsNodes.map(n => n.hasSavedPosition ? { ...n, pinned: true } : n))
        : physicsNodes;
      commitPositions(staged, false);
      return;
    }
    const instant = initial || reducedMotion() || (!changed.size && !pinsChanged);
    const distance = p.nodeDistance ?? 1;
    const sim = startSimulation(physicsNodes, {
      pinWinners: winners, nodeDistanceScale: distance, activeIds,
      mode: instant ? "instant" : "space",
      repulsionRange: 90 * distance,
      existingAnchor: instant ? .016 : .0003,
      newAnchor: initial ? .016 : 0,
      maxTicks: initial ? 90 : undefined,
    });
    if (!sim) return;

    pendingMotion.current = activeIds ?? "all";
    setSettlingIds(new Set(activeIds ?? changed));
    commitPositions(sim.nodes, false);
    animateFloating(sim);
  }, [p.notes, p.allNotes, edges, p.pinCandidates, p.emptySpace, p.layoutReadOnly, releasedGraph]);

  useLayoutEffect(() => {
    const req = p.autoPlaceRequest;
    if (!req) {
      cancelAutoPlace();
      return;
    }
    if (req.seq === handledAutoPlaceSeqRef.current) return;
    handledAutoPlaceSeqRef.current = req.seq;
    const kingIdSet = new Set(req.kingIds);
    const pins = p.notes.filter(n => n.pinned);
    if (p.layoutReadOnly || !hasMountedRef.current || dragRef.current || pins.length < 2 ||
        pins.length !== kingIdSet.size || pins.some(n => !kingIdSet.has(n.id))) {
      p.onAutoPlaceCancelled();
      return;
    }
    stopMotion();
    clearTimeout(settleFadeTimerRef.current);
    beforeAutoPlace.current ??= new Map(livePositionsRef.current);
    const physicsNodes = liveNodes();
    const instant = reducedMotion();
    const finalizeKingPlace = (nodes: PhysicsCardNode[]) => {
      kingSimActiveRef.current = false;
      beforeAutoPlace.current = null;
      pendingMotion.current = null;
      resumeMotion.current = null;
      const nextPos: Record<string, PlanePos> = {};
      const kingUpdates: Array<{ id: string; date: string; x: number; y: number }> = [];
      const autoPositions: Record<string, PlanePos> = {};
      const nextSnap = new Map(prevNoteSnapshotRef.current);

      for (const [index, node] of nodes.entries()) {
        // Hidden pins participate as fixed obstacles. Only visible pins
        // belong to this explicit Auto place request.
        const fixed = node.pinned && !kingIdSet.has(node.id);
        const rx = fixed ? node.x : Math.round(node.x * 100) / 100;
        const ry = fixed ? node.y : Math.round(node.y * 100) / 100;
        const pos = { x: rx, y: ry };
        nextPos[node.id] = pos;
        livePositionsRef.current.set(node.id, pos);
        liveVelocitiesRef.current.set(node.id, { vx: 0, vy: 0 });

        const note = p.allNotes[index];
        if (note) {
          nextSnap.set(node.id, {
            text: note.previewText ?? note.text,
            pinned: kingIdSet.has(node.id) || Boolean(note.pinned),
            x: rx,
            y: ry,
          });
        }
        if (note && kingIdSet.has(node.id)) {
          kingUpdates.push({ id: node.id, date: note.date, x: rx, y: ry });
        } else if (!node.pinned) {
          autoPositions[node.id] = pos;
        }
      }
      prevNoteSnapshotRef.current = nextSnap;
      setPositions(nextPos);
      p.onKingAutoPlaceSettled?.(kingUpdates, autoPositions);

      if (instant) {
        setSettlingIds(new Set());
        setActiveKingEdges([]);
      } else {
        settleFadeTimerRef.current = window.setTimeout(() => {
          setSettlingIds(new Set());
          setActiveKingEdges([]);
        }, 1400);
      }
    };

    kingSimActiveRef.current = true;
    const sim = startSimulation(physicsNodes, {
      pinCandidates: p.pinCandidates,
      mode: instant ? "instant" : "space",
      nodeDistanceScale: p.nodeDistance ?? 1,
      repulsionRange: 90 * (p.nodeDistance ?? 1),
      kingAutoPlace: {
        kingIds: kingIdSet,
        kingEdges: req.kingEdges,
        kingDistanceScale: req.kingDistance ?? p.kingDistance ?? 1,
      },
    }, finalizeKingPlace);

    if (!sim) return;
    setActiveKingEdges(req.kingEdges);
    setSettlingIds(new Set(p.notes.map((n) => n.id)));

    let lastFrameTime = performance.now();
    const animateKings = (now: number) => {
      if (!kingSimActiveRef.current) return;
      const dtScale = Math.min(2.0, Math.max(0.25, (now - lastFrameTime) / 16.667));
      lastFrameTime = now;
      sim.step(dtScale);
      if (sim.settled) {
        finalizeKingPlace(sim.nodes);
        return;
      }
      commitPositions(sim.nodes, false);
      simFrameRef.current = requestAnimationFrame(animateKings);
    };
    simFrameRef.current = requestAnimationFrame(animateKings);
  }, [p.autoPlaceRequest]);

  useLayoutEffect(() => {
    const nextDist = p.nodeDistance ?? 1;
    if (Math.abs(nextDist - prevNodeDistanceRef.current) <= 0.001) {
      return;
    }
    prevNodeDistanceRef.current = nextDist;

    if (
      dragRef.current ||
      !hasMountedRef.current ||
      kingSimActiveRef.current ||
      !p.allNotes.some((n) => !n.pinned)
    ) {
      return;
    }

    stopMotion();
    const physicsNodes = liveNodes();
    const instant = reducedMotion();
    const sim = startSimulation(physicsNodes, {
      pinCandidates: p.pinCandidates,
      mode: instant ? "instant" : "space",
      nodeDistanceScale: nextDist,
      repulsionRange: 90 * nextDist,
      rebalanceSpacing: true,
    });

    if (!sim) return;

    pendingMotion.current = "all";
    animateFloating(sim);
  }, [p.nodeDistance]);

  const inspecting = p.preview?.id || hover || p.selected || draggingId;

  const byId = useMemo(() => new Map(displayed.map(n => {
    const pos = positions[n.id] ?? n.position ?? { x: 0, y: 0 };
    return [n.id, {
      n, pos,
      x: size.w / 2 + pos.x * fullScale,
      y: size.h / 2 - pos.y * fullScale,
    }];
  })), [displayed, positions, size]);

  function liveNodes(draggedId?: string, nextX = 0, nextY = 0): PhysicsCardNode[] {
    return p.allNotes.map((n) => {
      const dims =
        measuredDimsRef.current.get(n.id) ??
        estimateCardDimensions(n.previewText ?? n.text);
      const cur =
        livePositionsRef.current.get(n.id) ?? n.position ?? { x: 0, y: 0 };
      const vel = liveVelocitiesRef.current.get(n.id);
      const isDragged = n.id === draggedId;
      return {
        id: n.id,
        x: isDragged ? nextX : cur.x,
        y: isDragged ? nextY : cur.y,
        vx: isDragged ? 0 : (vel?.vx ?? 0),
        vy: isDragged ? 0 : (vel?.vy ?? 0),
        width: dims.width,
        height: dims.height,
        pinned: isDragged || Boolean(n.pinned),
        hasSavedPosition: true,
        isNew: false,
        savedX: isDragged ? nextX : cur.x,
        savedY: isDragged ? nextY : cur.y,
      };
    });
  }

  function stepInteractiveDragPhysics(now: number) {
    const drag = dragRef.current;
    if (!drag || !drag.moved || !drag.sim) return;
    const dtScale = Math.min(
      2.0,
      Math.max(0.25, (now - drag.lastFrameTime) / 16.667),
    );
    drag.lastFrameTime = now;

    for (const node of drag.sim.nodes) {
      if (node.id === drag.id) {
        node.x = drag.lastX;
        node.y = drag.lastY;
        node.vx = 0;
        node.vy = 0;
        node.pinned = true;
      }
    }
    drag.sim.settled = false;
    drag.sim.ticks = 0;
    drag.sim.step(dtScale);

    commitPositions(drag.sim.nodes, false);
    drag.simFrame = requestAnimationFrame(stepInteractiveDragPhysics);
  }

  // Pan and zoom only change the camera transform. Keep the card and
  // thread subtrees stable across those frames; build cluster totals once.
  const scene = useMemo(() => {
    const clusters = new Map(p.clusters.map(c => [c.id, c]));
    const groups = new Map<string, { x: number; y: number; length: number }>();
    if (p.stars) {
      for (const {n, x, y} of byId.values()) {
        if (!n.clusterId) continue;
        const sum = groups.get(n.clusterId) ?? { x: 0, y: 0, length: 0 };
        sum.x += x;
        sum.y += y;
        sum.length++;
        groups.set(n.clusterId, sum);
      }
    }
    const kingPairs = new Set(activeKingEdges.flatMap(edge => [
      edge.source + ":" + edge.target, edge.target + ":" + edge.source,
    ]));
    return (
      <>
        {p.stars &&
          p.clusters.map((c) => {
            const group = groups.get(c.id);
            if (!group || group.length < 2) return null;
            return (
              <div
                key={c.id}
                aria-hidden="true"
                className="region-glow"
                style={{
                  left: group.x / group.length,
                  top: group.y / group.length,
                  width: Math.min(460, cardSize * fullScale * (2.6 + Math.sqrt(group.length) * 0.55)),
                  background:
                    "radial-gradient(circle," + c.color + "11,transparent 70%)",
                }}
              />
            );
          })}
        <svg className="threads" aria-hidden="true">
          {activeKingEdges.map((e) => {
            const a = byId.get(e.source),
              b = byId.get(e.target);
            return a && b ? (
              <line
                key={"king::" + a.n.id + "::" + b.n.id}
                className="king-thread"
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                strokeDasharray="5 3"
                strokeOpacity={Math.min(0.85, 0.35 + e.similarity * 0.5)}
              />
            ) : null;
          })}
          {edges.map((e) => {
            if (kingPairs.has(e.source + ":" + e.target)) return null;
            if (
              e.source !== inspecting &&
              e.target !== inspecting &&
              !settlingIds.has(e.source) &&
              !settlingIds.has(e.target)
            ) {
              return null;
            }
            const a = byId.get(e.source),
              b = byId.get(e.target);
            return a && b ? (
              <line
                key={a.n.id + "::" + b.n.id}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                strokeDasharray={
                  e.evidence?.kind === "embedding" ? "4 3" : "2 3"
                }
                strokeOpacity={Math.min(0.75, 0.2 + e.similarity * 0.5)}
              />
            ) : null;
          })}
        </svg>
        <div ref={cardList}>
          {displayed.map((n, i) => {
            const center = byId.get(n.id);
            const cluster = n.clusterId ? clusters.get(n.clusterId) : undefined;
            const isDragging = draggingId === n.id;
            const canPin = !p.layoutReadOnly && i < p.notes.length;
            return (
              <button
                key={n.id}
                ref={p.preview?.id === n.id ? previewCard : undefined}
                data-note-id={n.id}
                aria-label={[
                  n.pinned ? "Pinned" : "",
                  n.isTask ? n.isCompleted ? "Completed task" : "Task" : "",
                  previews[i],
                ].filter(Boolean).join(", ")}
                className={
                  "glassnote" +
                  (p.selected === n.id ? " selected" : "") +
                  (p.preview?.id === n.id ? " search-focus" : "") +
                  (n.pinned ? " pinned" : "") +
                  (isDragging ? " dragging" : "")
                }
                aria-keyshortcuts={"ArrowLeft ArrowRight ArrowUp ArrowDown" + (canPin ? " P" : "")}
                onKeyDown={e => {
                  if (e.currentTarget !== document.activeElement || e.defaultPrevented ||
                      e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
                      e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 ||
                      dragRef.current || pan.current) return;
                  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
                    e.preventDefault();
                    const next = adjacentCard(n.id, e.key, p.notes, livePositionsRef.current);
                    if (next !== undefined) {
                      const card = cardList.current?.children[next] as HTMLButtonElement | undefined;
                      card?.focus({ preventScroll: true });
                    }
                    return;
                  }
                  if (!canPin || e.key.toLowerCase() !== "p" || e.repeat) return;
                  e.preventDefault();
                  const live = livePositionsRef.current.get(n.id) ?? center?.pos;
                  if (n.pinned) p.onUnpinNote?.(n.id);
                  else if (live) p.onPinNote?.(n.id, n.date, live.x, live.y);
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  suppressClickIdRef.current = "";
                  if (!canPin || e.button !== 0 || !e.isPrimary || dragRef.current) return;
                  const cur = center?.pos ?? { x: 0, y: 0 };
                  dragRef.current = {
                    id: n.id,
                    pointerId: e.pointerId,
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    originX: cur.x,
                    originY: cur.y,
                    moved: false,
                    // Pointer capture redirects pointerup to the card.
                    startedOnPin: (e.target as Element).matches(".pin-dot"),
                    lastX: cur.x,
                    lastY: cur.y,
                    sim: null,
                    lastFrameTime: performance.now(),
                    simFrame: 0,
                  };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  const drag = dragRef.current;
                  if (!drag || drag.id !== n.id || drag.pointerId !== e.pointerId)
                    return;
                  const dxPx = e.clientX - drag.startClientX;
                  const dyPx = e.clientY - drag.startClientY;
                  if (!drag.moved && Math.hypot(dxPx, dyPx) < DRAG_THRESHOLD_PX) {
                    return;
                  }
                  const scaleFactor = cameraRef.current.zoom * fullScale;
                  const nextX = drag.originX + dxPx / scaleFactor;
                  const nextY = drag.originY - dyPx / scaleFactor;
                  drag.lastX = Math.round(nextX * 100) / 100;
                  drag.lastY = Math.round(nextY * 100) / 100;
                  if (!drag.moved) {
                    // Inspecting a note should never stop an in-flight settle.
                    drag.moved = true;
                    cancelAutoPlace();
                    drag.snapshot = new Map(livePositionsRef.current);
                    stopMotion();
                    setManual(cameraRef.current);
                    setDraggingId(n.id);
                    p.onDragStart?.();
                    if (!reducedMotion()) {
                      drag.sim = new SpaceSimulation(
                        liveNodes(n.id, drag.lastX, drag.lastY),
                        edges,
                        {
                          mode: "space",
                          pinCandidates: p.pinCandidates,
                          nodeDistanceScale: p.nodeDistance ?? 1,
                          repulsionRange: 90 * (p.nodeDistance ?? 1),
                          existingAnchor: 0.0003,
                        },
                      );
                      drag.lastFrameTime = performance.now();
                      drag.simFrame = requestAnimationFrame(stepInteractiveDragPhysics);
                    }
                  }
                  if (!drag.sim) {
                    const pos = { x: drag.lastX, y: drag.lastY };
                    livePositionsRef.current.set(n.id, pos);
                    setPositions(prev => ({ ...prev, [n.id]: pos }));
                  }
                }}
                onPointerUp={(e) => {
                  const drag = dragRef.current;
                  if (!drag || drag.id !== n.id || drag.pointerId !== e.pointerId)
                    return;
                  endDrag(drag);
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                  if (drag.moved) {
                    suppressClickIdRef.current = n.id;
                    livePositionsRef.current.set(n.id, {
                      x: drag.lastX,
                      y: drag.lastY,
                    });
                    liveVelocitiesRef.current.set(n.id, { vx: 0, vy: 0 });
                    p.onPinNote?.(n.id, n.date, drag.lastX, drag.lastY);
                    return;
                  }
                  if ((e.altKey || drag.startedOnPin) && n.pinned && p.onUnpinNote) {
                    suppressClickIdRef.current = n.id;
                    p.onUnpinNote(n.id);
                  }
                }}
                onPointerCancel={e => cancelDrag(e.pointerId)}
                onLostPointerCapture={e => cancelDrag(e.pointerId)}
                onClick={e => {
                  if (suppressClickIdRef.current === n.id) {
                    suppressClickIdRef.current = "";
                    // Letting a pin float can remove the dot before click
                    // fires. Never swallow a subsequent keyboard activation.
                    if (e.detail !== 0) return;
                  }
                  p.pick(n);
                }}
                onPointerEnter={() => setHover(n.id)}
                onPointerLeave={() => setHover("")}
                onFocus={e => {
                  setHover(n.id);
                  // Escape returns focus before the search camera pulls back.
                  // Its temporary coordinates must not replace the manual view.
                  if (p.preview || !center || !e.currentTarget.matches(":focus-visible")) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (rect.left < 0 || rect.right > size.w || rect.top < 50 || rect.bottom > size.h - 70) {
                    setManual({ ...center.pos, zoom: Math.max(.85, cameraRef.current.zoom) });
                  }
                }}
                onBlur={() => setHover("")}
                title={
                  !canPin ? previews[i] : n.pinned
                    ? `${previews[i]}\n\nPinned · Press P, click the dot or Alt-click to let float`
                    : `${previews[i]}\n\nDrag or press P to pin`
                }
                style={
                  {
                    transform: `translate(${(center?.x ?? size.w / 2).toFixed(3)}px, ${(center?.y ?? size.h / 2).toFixed(3)}px) translate(-50%, -50%)`,
                    "--tone": cluster?.color || "#c7ccde",
                  } as React.CSSProperties
                }
              >
                <span className="card-head">
                  <span className="cardmark" aria-hidden="true">
                    {n.isTask && (n.isCompleted ? "☑" : "□")}
                  </span>
                  {n.pinned && (
                    <span
                      className="pin-dot"
                      title={canPin ? "Pinned position — click to let float" : "Pinned"}
                      aria-label="Pinned position"
                    />
                  )}
                </span>
                <span className={"cardtext" + (n.isCompleted ? " struck" : "")}>
                  {previews[i]}
                </span>
              </button>
            );
          })}
        </div>
      </>
    );
  }, [p, byId, displayed, previews, edges, activeKingEdges, inspecting, settlingIds, draggingId, size]);

  return (
    <div
      ref={area}
      className="plane space-map"
      aria-busy={arranging}
      onPointerDown={(e) => {
        if (arranging || e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        pan.current = { x: e.clientX, y: e.clientY, camera: cameraRef.current };
      }}
      onPointerMove={(e) => {
        const start = pan.current;
        if (!start || !e.isPrimary) return;
        const c = start.camera;
        setManual({
          ...c,
          x: c.x - (e.clientX - start.x) / (c.zoom * fullScale),
          y: c.y + (e.clientY - start.y) / (c.zoom * fullScale),
        });
      }}
      onPointerUp={() => { pan.current = null; }}
      onPointerCancel={() => { pan.current = null; }}
      onLostPointerCapture={() => { pan.current = null; }}
    >
      <CameraLayer
        size={size}
        base={manual ?? fitted}
        manual={manual}
        reset={p.reset}
        current={cameraRef}
        stars={p.stars}
        grid={p.grid}
        previewId={p.preview?.id}
        previewPos={p.preview && byId.get(p.preview.id)?.pos}
        previewCard={previewCard}
        panelLeft={p.panelLeft}
      >
        {scene}
      </CameraLayer>
    </div>
  );
}
