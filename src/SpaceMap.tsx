import {
  cloneElement,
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
import { BACKGROUND_LAYOUT_SIZE, INTERACTIVE_LAYOUT_SIZE, settleLayout } from "./engine/settleLayout";
import { layoutMotion } from "./layoutMotion";
import { RegionGlows, Threads } from "./MapRelations";
import CardPeek, { type Inspection } from "./CardPeek";
import { cardBounds, cardText, estimateCardDimensions, taskLabel } from "./cards";
import { adjacentCard, cameraBetween, cardInView, entryCard, frameNote, fullScale, zoomAt, zoomAtCard, type Camera, type Size } from "./camera";
import { useSpaceCamera } from "./useSpaceCamera";
import { canRestoreMap, type SettledMap } from "./placementUndo";
import { cardPreview } from "./cardPreview";
import Sky from "./Sky";

export type MapControls = {
  zoom: (direction: 1 | -1) => void;
  focusCenter: () => void;
  flushCamera: () => void;
  capture: () => SettledMap | undefined;
  restore: (snapshot: SettledMap) => void;
};

type MapProps = {
  controls: React.Ref<MapControls>;
  cameraId: string;
  clusters: TopicCluster[];
  notes: AtomicNote[]; // Visible cards, in DOM order
  allNotes: AtomicNote[]; // The active Space, including filtered-out cards
  layoutReadOnly: boolean;
  arranging: boolean;
  allowPeek: boolean;
  createdId?: string;
  onArranging: (active: boolean) => void;
  onDragStart?: () => void;
  onAutoPlaceCancelled: (seq: number) => void;
  emptySpace: boolean;
  edges: SemanticEdge[];
  modelRevision?: string;
  pinCandidates?: PinCandidates;
  selected: string;
  preview?: AtomicNote;
  panelLeft?: number;
  grid: boolean;
  stars: boolean;
  covered: boolean;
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
type PinMove = { from: PlanePos & { id: string }; nodes: PhysicsCardNode[]; distance: number };
const DRAG_THRESHOLD_PX = 5;
// A single animated step at this scale can take more than a display frame
// once style, layout and painting are included. Defer gravity until release.
const LIVE_MOTION_LIMIT = 1500;
const cardTransform = (x: number, y: number) =>
  "translate(" + x.toFixed(3) + "px, " + y.toFixed(3) + "px) translate(-50%, -50%)";

function measureCards(nodes: AtomicNote[], list: HTMLDivElement | null) {
  const buttons = list?.children;
  const dims = new Map<string, { width: number; height: number }>();
  nodes.forEach((note, i) => {
    const el = buttons?.[i] as HTMLButtonElement | undefined;
    const width = el?.offsetWidth, height = el?.offsetHeight;
    dims.set(note.id, width && height
      ? { width: width / fullScale, height: height / fullScale }
      : estimateCardDimensions(cardText(note)));
  });
  return dims;
}

function deferMotion(count: number) {
  return count >= LIVE_MOTION_LIMIT || matchMedia("(prefers-reduced-motion: reduce)").matches;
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
  covered: boolean;
  grid: boolean;
  previewId?: string;
  previewPos?: PlanePos;
  previewCard: React.RefObject<HTMLButtonElement | null>;
  panelLeft?: number;
  threads: React.ReactNode;
  overlay?: React.ReactNode;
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
  const transform = `translate(${offset.x}px, ${offset.y}px) scale(${camera.zoom})`;
  const gridSize = 64 * Math.pow(2, Math.log2(camera.zoom) % 1);
  return (
    <>
      {p.stars && <Sky size={size} covered={p.covered} pan={offset} />}
      {p.grid && (
        <div className="space-grid" style={{
          backgroundSize: `${gridSize}px ${gridSize}px`,
          backgroundPosition: `${size.w / 2 + offset.x}px ${size.h / 2 + offset.y}px`,
        }} />
      )}
      <div className="space-viewport">
        <svg className={camera.zoom < .2 ? "threads distant" : "threads"} aria-hidden="true">
          <g style={{ transform, transformOrigin: "center" }}>{p.threads}</g>
        </svg>
        <div className={camera.zoom < 1 / 14 ? "space-content miniature" : "space-content"} style={{ transform }}>
          {p.children}
        </div>
        {!view && p.overlay}
      </div>
    </>
  );
}

export default function SpaceMap(p: MapProps) {
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 960, h: 640 });
  const pan = useRef<{ x: number; y: number; camera: Camera } | null>(null);
  const [inspection, inspect] = useState<Inspection>();
  const [tabStop, setTabStop] = useState("");
  const [held, setHeld] = useState<{ id: string; camera: Camera }>();
  const draggingId = held?.id ?? "";
  const [direct, setDirect] = useState<PlanePos & { id: string }>();
  const [reconcile, setReconcile] = useState(0);
  const restoreMap = useRef<SettledMap>(undefined);
  const [settlingIds, setSettlingIds] = useState<Set<string>>(() => new Set());
  const [activeKingEdges, setActiveKingEdges] = useState<SemanticEdge[]>([]);
  const cardList = useRef<HTMLDivElement>(null);
  const previewCard = useRef<HTMLButtonElement>(null);
  // A search preview adds one temporary DOM card without changing the fit or solver.
  const displayed = useMemo(() => {
    const note = p.preview;
    return note && !p.notes.some((n) => n.id === note.id) ? [...p.notes, note] : p.notes;
  }, [p.notes, p.preview]);
  // A graph update can replace every node object after a single edit.
  // Reuse grapheme wrapping only for unchanged text still on this map.
  const lastPreviews = useRef(new Map<string, string>());
  const { previews, wrapped } = useMemo(() => {
    const wrapped = new Map<string, string>();
    const previews = displayed.map(n => {
      const text = cardText(n);
      const lines = lastPreviews.current.get(text) ?? wrapped.get(text) ?? cardPreview(text);
      wrapped.set(text, lines);
      return lines;
    });
    return { previews, wrapped };
  }, [displayed]);
  useLayoutEffect(() => { lastPreviews.current = wrapped; }, [wrapped]);

  const [positions, setPositions] = useState<Record<string, PlanePos>>({});
  const livePositionsRef = useRef<Map<string, PlanePos>>(new Map());
  const { manual: chosen, setManual, restore: restoreCamera, flush: flushCamera } =
    useSpaceCamera(p.cameraId, p.reset, size, livePositionsRef);
  // Lock the current framing during the gesture, including a search preview.
  // Only a committed drop may replace the user's view or leave Fit mode.
  const manual = held?.camera ?? chosen;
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
        estimateCardDimensions(cardText(note))),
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

  useLayoutEffect(() => {
    const el = area.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      if (!hasMountedRef.current || dragRef.current || pan.current) return;
      inspect(undefined);
      const rect = el.getBoundingClientRect();
      const dx = event.clientX - rect.left - rect.width / 2;
      const dy = event.clientY - rect.top - rect.height / 2;
      const current = cameraRef.current;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const delta = event.deltaY * unit;
      // Start from the visible preview, even if a previous manual camera
      // exists. Later events in the same render batch use its pending zoom.
      setManual(prev => zoomAt(prev && prev !== chosen ? prev : current, dx, dy, delta, fitted.zoom));
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [chosen, fitted.zoom, setManual]);

  const droppedPin = useRef<PinMove | null>(null);
  const dragRef = useRef<{
    id: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    left: number;
    top: number;
    grabX: number;
    grabY: number;
    camera?: Camera;
    moved: boolean;
    startedOnPin: boolean;
    lastX: number;
    lastY: number;
    sim: SpaceSimulation | null;
    snapshot?: Map<string, PlanePos>;
    pinMove?: PinMove;
    graphDeferred?: boolean;
    lastFrameTime: number;
    simFrame: number;
  } | null>(null);
  const suppressClickIdRef = useRef<string>("");
  function focusCard(index?: number) {
    if (index === undefined) return;
    const card = cardList.current?.children[index] as HTMLButtonElement | undefined;
    card?.focus({ preventScroll: true });
  }
  useImperativeHandle(p.controls, () => ({
    flushCamera,
    capture() {
      if (!hasMountedRef.current || !p.modelRevision || pendingMotion.current || dragRef.current || kingSimActiveRef.current) return;
      return { notes: p.allNotes, edges: p.edges, model: p.modelRevision, distance: p.nodeDistance ?? 1,
        positions: new Map(livePositionsRef.current) };
    },
    restore(snapshot) {
      restoreMap.current = snapshot;
      setReconcile(n => n + 1);
    },
    focusCenter() {
      if (!hasMountedRef.current || dragRef.current || pan.current || arranging) return;
      focusCard(entryCard(cameraRef.current, size, p.notes, livePositionsRef.current));
    },
    zoom(direction) {
      if (!hasMountedRef.current || dragRef.current || pan.current || !p.notes.length) return;
      const current = cameraRef.current;
      const focus = document.activeElement;
      const card = focus instanceof HTMLButtonElement && focus.parentElement === cardList.current &&
        focus.matches(":focus-visible") ? focus : undefined;
      const pos = card && livePositionsRef.current.get(card.dataset.noteId!);
      const bounds = card && { w: card.offsetWidth, h: card.offsetHeight };
      setManual(prev => {
        const from = prev && prev !== chosen ? prev : current;
        return pos && bounds
          ? zoomAtCard(from, pos, bounds, size, -100 * direction, fitted.zoom)
          : zoomAt(from, 0, 0, -100 * direction, fitted.zoom);
      });
    },
  }), [chosen, fitted.zoom, p.notes, p.allNotes, p.edges, p.modelRevision, p.nodeDistance, setManual, size, arranging, flushCamera]);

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
    p.onAutoPlaceCancelled(handledAutoPlaceSeqRef.current);
  }

  function endDrag(drag: NonNullable<typeof dragRef.current>) {
    dragRef.current = null;
    cancelAnimationFrame(drag.simFrame);
    setHeld(undefined);
    setDirect(undefined);
    if (drag.graphDeferred) setReconcile(v => v + 1);
  }

  function cancelDrag(pointerId?: number) {
    const drag = dragRef.current;
    if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) return;
    endDrag(drag);
    suppressClickIdRef.current = drag.id;
    if (drag.snapshot) {
      restorePositions(drag.snapshot);
      resumeMotion.current?.();
    }
  }

  useLayoutEffect(() => {
    // A captured pointer can outlive the canvas interaction. Do not let
    // its delayed release pin a card or replace a newly opened editor.
    if (p.covered) {
      pan.current = null;
      cancelDrag();
    }
  }, [p.covered]);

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

  function settleCards(
    nodes: PhysicsCardNode[],
    options: Omit<PhysicsOptions, "mode">,
    animate: boolean,
    onAutoPlace?: (nodes: PhysicsCardNode[]) => void,
    preview = nodes,
  ) {
    // Solve to the same destination at every refresh rate. Only a live
    // pointer drag uses an open-ended, frame-by-frame physics simulation.
    const done = (target: PhysicsCardNode[]) => {
      cancelJob.current = undefined;
      if (onAutoPlace) return onAutoPlace(target);
      commitPositions(target, true);
      if (animate) {
        settleFadeTimerRef.current = window.setTimeout(() => setSettlingIds(new Set()), 1400);
      }
    };
    const solved = (target: PhysicsCardNode[]) => {
      const motion = animate && layoutMotion(preview, target,
        next => commitPositions(next, false), () => done(target));
      if (!motion) return done(target);
      const play = () => {
        cancelJob.current = motion.pause;
        motion.play();
      };
      if (!onAutoPlace) resumeMotion.current = play;
      play();
    };

    const background = nodes.length >= (hasMountedRef.current ? INTERACTIVE_LAYOUT_SIZE : BACKGROUND_LAYOUT_SIZE);
    if (!onAutoPlace && (animate || background)) {
      pendingMotion.current = options.activeIds ?? "all";
      if (!hasMountedRef.current) setArranging(true);
      else commitPositions(preview, false);
    }
    if (!background) {
      solved(new SpaceSimulation(nodes, edges, options).settleAll());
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
      cancelJob.current = settleLayout({ nodes, edges: weights, options: config }, solved);
    };
    // A drag can interrupt the worker. Escape restarts the same solve.
    if (!onAutoPlace) resumeMotion.current = run;
    run();
  }

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      inspect(undefined);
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
    const checkpoint = restoreMap.current;
    restoreMap.current = undefined;
    if (!checkpoint && prevGraph?.allNotes === p.allNotes && p.allNotes.length && prevGraph.edges === edges &&
        prevGraph.pinCandidates === p.pinCandidates && prevGraph.layoutReadOnly === p.layoutReadOnly &&
        p.notes.every(n => {
          const next = dims.get(n.id)!;
          const old = measuredDimsRef.current.get(n.id);
          return old?.width === next.width && old.height === next.height;
        })) {
      if (dragRef.current && !p.notes.some(n => n.id === dragRef.current?.id)) cancelDrag();
      return;
    }
    const drop = droppedPin.current;
    droppedPin.current = null;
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
    const restoring = checkpoint && canRestoreMap(checkpoint, p.allNotes, edges, p.nodeDistance ?? 1, p.modelRevision);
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
      const live = (restoring ? checkpoint.positions : livePositionsRef.current).get(n.id);
      const pinned = Boolean(n.pinned);
      const pos = pinned ? n.position : live ?? n.position;
      const x = pos?.x ?? 0, y = pos?.y ?? 0;
      const text = cardText(n);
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
    if (restoring) {
      // Undo a settled placement exactly. Running gravity from the moved
      // cards can choose a different arrangement under the same pins.
      prevNodeDistanceRef.current = p.nodeDistance ?? 1;
      if (provisional) {
        restoreMap.current = checkpoint;
        pendingMotion.current = "all";
      }
      commitPositions(physicsNodes, !provisional);
      return;
    }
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
    const instant = initial || deferMotion(p.allNotes.length) || (!changed.size && !pinsChanged);
    const distance = p.nodeDistance ?? 1;
    // Resolve every winner before reusing a settled group. A live drag is
    // a preview, so solve from the same geometry regardless of frame count.
    const move = drop && drop.distance === distance && !pending && !linksChanged && !membershipChanged &&
      changed.size === 1 && changed.has(drop.from.id) && prevGraph?.pinCandidates === p.pinCandidates &&
      drop.nodes.length === physicsNodes.length && drop.nodes.every((n, i) => {
        const now = physicsNodes[i];
        return n.id === now.id && n.pinned === now.pinned && n.width === now.width && n.height === now.height;
      }) ? drop : undefined;
    const seed = move ? move.nodes.map((n, i) => n.pinned ? physicsNodes[i] : n) : physicsNodes;
    if (!instant) setSettlingIds(new Set(activeIds ?? changed));
    settleCards(seed, {
      pinOrigin: move?.from,
      pinWinners: winners, nodeDistanceScale: distance, activeIds,
      repulsionRange: 90 * distance,
      existingAnchor: .016,
      newAnchor: initial ? .016 : 0,
      maxTicks: initial ? 90 : undefined,
    }, !instant, undefined, physicsNodes);
  }, [p.notes, p.allNotes, edges, p.pinCandidates, p.emptySpace, p.layoutReadOnly, reconcile]);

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
      p.onAutoPlaceCancelled(req.seq);
      return;
    }
    stopMotion();
    clearTimeout(settleFadeTimerRef.current);
    beforeAutoPlace.current ??= new Map(livePositionsRef.current);
    const physicsNodes = liveNodes();
    const instant = deferMotion(p.allNotes.length);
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
            text: cardText(note),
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
    if (!instant) {
      setActiveKingEdges(req.kingEdges);
      setSettlingIds(new Set(p.notes.map(n => n.id)));
    }
    settleCards(physicsNodes, {
      pinCandidates: p.pinCandidates,
      nodeDistanceScale: p.nodeDistance ?? 1,
      repulsionRange: 90 * (p.nodeDistance ?? 1),
      kingAutoPlace: {
        kingIds: kingIdSet,
        kingEdges: req.kingEdges,
        kingDistanceScale: req.kingDistance ?? p.kingDistance ?? 1,
      },
    }, !instant, finalizeKingPlace);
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
    const instant = deferMotion(p.allNotes.length);
    settleCards(physicsNodes, {
      pinCandidates: p.pinCandidates,
      nodeDistanceScale: nextDist,
      repulsionRange: 90 * nextDist,
      rebalanceSpacing: true,
    }, !instant);
  }, [p.nodeDistance]);

  const inspecting = draggingId || p.preview?.id || inspection?.id || p.selected;
  const overview = (manual ?? fitted).zoom < .72;

  const byId = useMemo(() => new Map(displayed.map((n, index) => {
    const pos = positions[n.id] ?? n.position ?? { x: 0, y: 0 };
    return [n.id, {
      n, pos, index,
      x: size.w / 2 + pos.x * fullScale,
      y: size.h / 2 - pos.y * fullScale,
    }];
  })), [displayed, positions, size]);

  // Filtering, archiving or Auto place can leave no cards on screen. Keep
  // the chosen view intact for Undo and offer a way back from the empty map.
  const offscreen = manual && p.allowPeek && !arranging && !draggingId &&
    !p.autoPlaceRequest && !pendingMotion.current && p.notes.length > 0 &&
    !p.notes.some(n => {
      const pos = byId.get(n.id)?.pos;
      return pos && cardInView(manual, pos, measuredDimsRef.current.get(n.id), size);
    });
  // A new note can settle near a distant pin. Preserve the view and
  // check once at settlement, never when the user later pans away.
  const created = p.createdId ? byId.get(p.createdId) : undefined;
  const checkedCapture = useRef("");
  const [offer, setOffer] = useState("");
  const outside = !!(manual && created &&
    !cardInView(manual, created.pos, measuredDimsRef.current.get(created.n.id), size));
  useLayoutEffect(() => {
    if (!created || !p.allowPeek || pendingMotion.current || arranging || draggingId) return;
    // An immediate solve updates the live map in an earlier layout effect.
    // Wait for the corresponding rendered positions before checking bounds.
    if (livePositionsRef.current.get(created.n.id) !== created.pos) return;
    if (checkedCapture.current !== created.n.id) {
      checkedCapture.current = created.n.id;
      setOffer(outside ? created.n.id : "");
    } else if (offer && !outside) setOffer("");
  }, [created, p.allowPeek, arranging, draggingId, outside, offer]);
  useEffect(() => {
    if (!offer) return;
    const timer = window.setTimeout(() => setOffer(""), 7000);
    return () => clearTimeout(timer);
  }, [offer]);
  const peek = overview && p.allowPeek && !arranging && !draggingId && inspection
    ? byId.get(inspection.id)?.n
    : undefined;
  // A modal dialog restores the native focus ring before the map can
  // inspect a card again. Restore the readable copy on keyboard return.
  useLayoutEffect(() => {
    const card = document.activeElement;
    if (p.allowPeek && overview && card instanceof HTMLButtonElement &&
        card.parentElement === cardList.current && card.dataset.noteId && card.matches(":focus-visible")) {
      inspect({ id: card.dataset.noteId, card, keyboard: true });
    }
  }, [p.allowPeek, overview]);

  // Filtering or archiving can remove a focused card without firing blur.
  useLayoutEffect(() => {
    if (inspection && !inspection.card.isConnected) inspect(undefined);
  }, [displayed, inspection]);

  function liveNodes(draggedId?: string, nextX = 0, nextY = 0): PhysicsCardNode[] {
    return p.allNotes.map((n) => {
      const dims =
        measuredDimsRef.current.get(n.id) ??
        estimateCardDimensions(cardText(n));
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

  // Opening the editor or moving through search should not rebuild thousands
  // of buttons. Event-only props must still refer to the current overlay.
  const actions = useRef(p);
  useLayoutEffect(() => { actions.current = p; });
  const cards = useMemo(() => {
    const clusters = new Map(p.clusters.map(c => [c.id, c]));
    return displayed.map((n, i) => {
      const center = byId.get(n.id);
      const cluster = n.clusterId ? clusters.get(n.clusterId) : undefined;
      const isDragging = draggingId === n.id;
      const canPin = !p.layoutReadOnly && i < p.notes.length;
      return (
        <button
          key={n.id}
          tabIndex={-1}
          data-note-id={n.id}
          aria-label={[
            n.pinned ? "Pinned" : "",
            taskLabel(n),
            previews[i],
          ].filter(Boolean).join(", ")}
          className={
            "glassnote" +
            (n.pinned ? " pinned" : "") +
            (isDragging ? " dragging" : "")
          }
          aria-keyshortcuts={"ArrowLeft ArrowRight ArrowUp ArrowDown [ ]" + (canPin ? " P" : "")}
          onKeyDown={e => {
            if (e.currentTarget !== document.activeElement || e.defaultPrevented ||
                e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
                e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 ||
                dragRef.current || pan.current) return;
            if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
              e.preventDefault();
              focusCard(adjacentCard(n.id, e.key, p.notes, livePositionsRef.current));
              return;
            }
            // Directional neighbors can form a disconnected graph. Cycle
            // the visible list as well, including perfectly overlapping pins.
            if (actions.current.allowPeek && (e.key === "[" || e.key === "]") && p.notes.length) {
              e.preventDefault();
              focusCard((i + (e.key === "]" ? 1 : -1) + p.notes.length) % p.notes.length);
              return;
            }
            if (actions.current.allowPeek && e.key === "Escape") {
              e.preventDefault();
              inspect(undefined);
              e.currentTarget.blur();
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
            inspect(undefined);
            suppressClickIdRef.current = "";
            if (!canPin || e.button !== 0 || !e.isPrimary || dragRef.current) return;
            const cur = center?.pos ?? { x: 0, y: 0 };
            const { left, top } = area.current!.getBoundingClientRect();
            const view = cameraRef.current, scale = view.zoom * fullScale;
            dragRef.current = {
              id: n.id,
              pointerId: e.pointerId,
              startClientX: e.clientX,
              startClientY: e.clientY,
              left, top,
              grabX: view.x + (e.clientX - left - size.w / 2) / scale - cur.x,
              grabY: view.y - (e.clientY - top - size.h / 2) / scale - cur.y,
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
            // The map can move or zoom between pointerdown and crossing the
            // threshold. Keep the grabbed point of the card under the cursor.
            const view = drag.camera ??= cameraRef.current;
            const scale = view.zoom * fullScale;
            const nextX = view.x + (e.clientX - drag.left - size.w / 2) / scale - drag.grabX;
            const nextY = view.y - (e.clientY - drag.top - size.h / 2) / scale - drag.grabY;
            drag.lastX = Math.round(nextX * 100) / 100;
            drag.lastY = Math.round(nextY * 100) / 100;
            if (!drag.moved) {
              // Inspecting a note should never stop an in-flight settle.
              drag.moved = true;
              cancelAutoPlace();
              drag.snapshot = new Map(livePositionsRef.current);
              const start = n.pinned && drag.snapshot.get(n.id);
              if (start && !drag.graphDeferred && hasMountedRef.current && !pendingMotion.current) {
                drag.pinMove = { from: { id: n.id, ...start }, nodes: liveNodes(), distance: p.nodeDistance ?? 1 };
              }
              stopMotion();
              setHeld({ id: n.id, camera: view });
              actions.current.onDragStart?.();
              if (!deferMotion(p.allNotes.length)) {
                drag.sim = new SpaceSimulation(
                  liveNodes(n.id, drag.lastX, drag.lastY),
                  edges,
                  {
                    mode: "space",
                    pinOrigin: drag.pinMove?.from,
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
              setDirect({ id: n.id, ...pos });
            }
          }}
          onPointerUp={(e) => {
            const drag = dragRef.current;
            if (!drag || drag.id !== n.id || drag.pointerId !== e.pointerId)
              return;
            // Returning a pin to its original coordinates is a no-op. Restore
            // followers displaced by live gravity, including interrupted motion.
            const original = n.pinned && drag.snapshot?.get(n.id);
            if (original && drag.lastX === Math.round(original.x * 100) / 100 &&
                drag.lastY === Math.round(original.y * 100) / 100) {
              cancelDrag(e.pointerId);
              return;
            }
            endDrag(drag);
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
            if (drag.moved) {
              if (drag.camera) setManual(drag.camera);
              suppressClickIdRef.current = n.id;
              livePositionsRef.current.set(n.id, {
                x: drag.lastX,
                y: drag.lastY,
              });
              if (!drag.sim) {
                const pos = { x: drag.lastX, y: drag.lastY };
                setPositions(prev => ({ ...prev, [n.id]: pos }));
              }
              liveVelocitiesRef.current.set(n.id, { vx: 0, vy: 0 });
              droppedPin.current = drag.graphDeferred ? null : drag.pinMove ?? null;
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
            actions.current.pick(n);
          }}
          onPointerEnter={e => {
            if (e.pointerType !== "touch" && !e.buttons && !dragRef.current && !pan.current) {
              inspect({ id: n.id, card: e.currentTarget, keyboard: false });
            }
          }}
          onPointerLeave={() => inspect(prev => prev?.id === n.id && !prev.keyboard ? undefined : prev)}
          onFocus={e => {
            setTabStop(n.id);
            if (!e.currentTarget.matches(":focus-visible")) return;
            inspect({ id: n.id, card: e.currentTarget, keyboard: true });
            // Escape returns focus before the search camera pulls back.
            // Its temporary coordinates must not replace the manual view.
            if (!actions.current.allowPeek || !center) return;
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.left < 0 || rect.right > size.w || rect.top < 50 || rect.bottom > size.h - 70) {
              setManual({ ...center.pos, zoom: Math.max(.85, cameraRef.current.zoom) });
            }
          }}
          onBlur={() => inspect(prev => prev?.id === n.id && prev.keyboard ? undefined : prev)}
          title={
            overview ? undefined : !canPin ? previews[i] : n.pinned
              ? `${previews[i]}\n\nPinned · Press P, click the dot or Alt-click to let float`
              : `${previews[i]}\n\nDrag or press P to pin`
          }
          style={
            {
              transform: cardTransform(center?.x ?? size.w / 2, center?.y ?? size.h / 2),
              "--tone": cluster?.color || "#c7ccde",
            } as React.CSSProperties
          }
        >
          <span className="card-head">
            <span className="cardmark" aria-hidden="true">
              {n.checklist ? (
                <span className="card-progress">{n.checklist.checked} / {n.checklist.total}</span>
              ) : n.isTask && (n.isCompleted ? "☑" : "□")}
            </span>
            {n.pinned && (
              <span
                className="pin-dot"
                title={overview ? undefined : canPin ? "Pinned position — click to let float" : "Pinned"}
                aria-label="Pinned position"
              />
            )}
          </span>
          <span className={"cardtext" + (n.isCompleted ? " struck" : "")}>
            {previews[i]}
          </span>
        </button>
      );
    });
  }, [p.notes, p.allNotes, p.layoutReadOnly, p.clusters, p.pinCandidates, p.nodeDistance,
    p.onPinNote, p.onUnpinNote, p.onAutoPlaceCancelled,
    byId, displayed, previews, edges, draggingId, size, overview]);

  const moving = useMemo(() => direct && ({
    id: direct.id,
    x: size.w / 2 + direct.x * fullScale,
    y: size.h / 2 - direct.y * fullScale,
  }), [direct, size]);

  // One Tab stop for the map. Arrow keys take over inside, and Tab can
  // still reach Write a note in a Space with thousands of buttons.
  const focusableCards = useMemo(() => {
    const next = cards.slice();
    if (p.notes.length) {
      const index = byId.get(tabStop)?.index ?? 0;
      const at = index < p.notes.length ? index : 0;
      next[at] = cloneElement(cards[at], { tabIndex: 0 });
    }
    const selected = byId.get(p.selected)?.index;
    if (selected !== undefined) next[selected] = cloneElement(next[selected], {
      className: next[selected].props.className + " selected",
    });
    const hit = p.preview && byId.get(p.preview.id)?.index;
    if (hit !== undefined) next[hit] = cloneElement(next[hit], {
      ref: previewCard, className: next[hit].props.className + " search-focus",
    });
    return next;
  }, [cards, byId, tabStop, p.notes.length, p.selected, p.preview?.id]);

  const visibleCards = useMemo(() => {
    if (!moving) return focusableCards;
    const at = byId.get(moving.id)?.index;
    if (at === undefined) return focusableCards;
    const next = focusableCards.slice();
    next[at] = cloneElement(next[at], {
      style: { ...next[at].props.style, transform: cardTransform(moving.x, moving.y) },
    });
    return next;
  }, [focusableCards, moving, byId]);

  return (
    <div
      ref={area}
      className="plane space-map"
      aria-busy={arranging}
      onPointerDown={(e) => {
        inspect(undefined);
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
        covered={p.covered}
        grid={p.grid}
        previewId={p.preview?.id}
        previewPos={p.preview && byId.get(p.preview.id)?.pos}
        previewCard={previewCard}
        panelLeft={p.panelLeft}
        overlay={offscreen ? (
          <button
            className="fit-visible"
            aria-keyshortcuts="Meta+0 Control+0"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => {
              setManual(null);
              if (!e.detail) requestAnimationFrame(() =>
                focusCard(entryCard(fitted, size, p.notes, livePositionsRef.current)));
            }}
          >
            Bring notes into view <kbd aria-hidden="true">⌘ 0</kbd>
          </button>
        ) : peek && inspection && <CardPeek key={peek.id} inspection={inspection} note={peek} />}
        threads={<Threads edges={edges} kingEdges={activeKingEdges} byId={byId}
          inspecting={inspecting} settling={settlingIds} moving={moving} />}
      >
        {p.stars && <RegionGlows byId={byId} clusters={p.clusters} />}
        <div ref={cardList}>{visibleCards}</div>
      </CameraLayer>
      {offer && p.allowPeek && outside && created?.n.id === offer && !draggingId && (
        <div className="capture-confirmation panel" role="status"
          onPointerDown={event => event.stopPropagation()}>
          Note saved outside this view
          <button onClick={() => {
            setOffer("");
            focusCard(created.index);
            setManual({ ...created.pos, zoom: 1 });
          }}>Show</button>
        </div>
      )}
    </div>
  );
}
