import {
  useEffect,
  useLayoutEffect,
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
  seedPosition,
  type PhysicsCardNode,
} from "./engine/physics2d";
import { cardBounds, cardSize, estimateCardDimensions } from "./cards";
import { cameraBetween, frameNote, fullScale, type Camera, type Size } from "./camera";
import { cardPreview } from "./cardPreview";
import {
  createStars,
  advanceStar,
  animateStars,
  createCurrent,
  wrap,
} from "./stars";

type MapProps = {
  clusters: TopicCluster[];
  notes: AtomicNote[];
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
      <div className="space-content" style={{
        transform: `translate(${offset.x}px, ${offset.y}px) scale(${camera.zoom})`,
      }}>
        {p.children}
      </div>
    </>
  );
}

export default function SpaceMap(p: MapProps) {
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 960, h: 640 });
  const [manual, setManual] = useState<Camera | null>(null);
  const pan = useRef<{ x: number; y: number; camera: Camera } | null>(null);
  const [hover, setHover] = useState("");
  const [draggingId, setDraggingId] = useState("");
  const [settlingIds, setSettlingIds] = useState<Set<string>>(() => new Set());
  const [activeKingEdges, setActiveKingEdges] = useState<SemanticEdge[]>([]);
  const cardList = useRef<HTMLDivElement>(null);
  const previewCard = useRef<HTMLButtonElement>(null);
  // Include a filtered match only in rendering, never in physics or fitting.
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
  const hasMountedRef = useRef<boolean>(false);
  const simFrameRef = useRef<number>(0);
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
    })));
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
    const observer = new ResizeObserver(([entry]) => {
      setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => { setManual(null); }, [p.reset]);

  useEffect(() => {
    const el = area.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      if (dragRef.current || pan.current) return;
      const rect = el.getBoundingClientRect();
      const dx = event.clientX - rect.left - rect.width / 2;
      const dy = event.clientY - rect.top - rect.height / 2;
      const c = cameraRef.current;
      setManual(() => {
        const zoom = Math.max(Math.min(0.02, fitted.zoom / 2),
          Math.min(5, c.zoom * Math.exp(-event.deltaY * 0.002)));
        // Keep the world point under the pointer fixed as the scale changes.
        const shift = (1 / c.zoom - 1 / zoom) / fullScale;
        return { x: c.x + dx * shift, y: c.y - dy * shift, zoom };
      });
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
    lastFrameTime: number;
    simFrame: number;
  } | null>(null);
  const suppressClickIdRef = useRef<string>("");

  const edges = p.edges;

  useEffect(() => {
    return () => {
      cancelAnimationFrame(simFrameRef.current);
      clearTimeout(settleFadeTimerRef.current);
      if (dragRef.current) {
        cancelAnimationFrame(dragRef.current.simFrame);
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (kingSimActiveRef.current) {
      return;
    }

    cancelAnimationFrame(simFrameRef.current);

    if (!p.notes.length) {
      // First capture after panning an empty Space should spawn in view.
      // Loading an existing Space must instead honor saved positions.
      hasMountedRef.current = p.emptySpace;
      livePositionsRef.current.clear();
      liveVelocitiesRef.current.clear();
      prevNoteSnapshotRef.current.clear();
      prevEdgeKeyRef.current = "";
      setPositions({});
      return;
    }

    // Measure actual DOM button dimensions before any zoom transform.
    const buttons = cardList.current?.children;
    const dims = new Map<string, { width: number; height: number }>();
    p.notes.forEach((note, i) => {
      const button = buttons?.[i] as HTMLButtonElement | undefined;
      const fallback = estimateCardDimensions(note.previewText ?? note.text);
      const width = button?.offsetWidth
        ? Math.max(24, button.offsetWidth / fullScale)
        : fallback.width;
      const height = button?.offsetHeight
        ? Math.max(18, button.offsetHeight / fullScale)
        : fallback.height;
      dims.set(note.id, { width, height });
    });
    measuredDimsRef.current = dims;

    if (dragRef.current) {
      return;
    }

    const edgeKey = edges
      .map((e) => `${e.source}:${e.target}:${e.similarity.toFixed(3)}`)
      .sort()
      .join("|");

    const prevSnap = prevNoteSnapshotRef.current;
    const isInitialMount = !hasMountedRef.current;
    hasMountedRef.current = true;
    const changedIds = new Set<string>();
    const justUnpinnedIds = new Set<string>();
    const brandNewIds = new Set<string>();

    for (const n of p.notes) {
      const prev = prevSnap.get(n.id);
      const isPinned = Boolean(n.pinned);
      const px = n.position?.x ?? 0;
      const py = n.position?.y ?? 0;
      if (!prev) {
        if (!isInitialMount) {
          brandNewIds.add(n.id);
          changedIds.add(n.id);
        }
      } else {
        if (prev.text !== n.text) {
          changedIds.add(n.id);
        }
        if (prev.pinned !== isPinned) changedIds.add(n.id);
        if (prev.pinned && !isPinned) {
          justUnpinnedIds.add(n.id);
        }
        if (
          isPinned &&
          (Math.abs(prev.x - px) > 0.25 || Math.abs(prev.y - py) > 0.25)
        ) {
          changedIds.add(n.id);
        }
      }
    }

    if (!isInitialMount && prevEdgeKeyRef.current !== edgeKey) {
      for (const e of edges) {
        if (changedIds.has(e.source) || changedIds.has(e.target)) {
          changedIds.add(e.source);
          changedIds.add(e.target);
        }
      }
    }

    const nextSnap = new Map<
      string,
      { text: string; pinned: boolean; x: number; y: number }
    >();
    for (const n of p.notes) {
      const live = livePositionsRef.current.get(n.id);
      nextSnap.set(n.id, {
        text: n.text,
        pinned: Boolean(n.pinned),
        x: n.pinned ? (n.position?.x ?? live?.x ?? 0) : (live?.x ?? n.position?.x ?? 0),
        y: n.pinned ? (n.position?.y ?? live?.y ?? 0) : (live?.y ?? n.position?.y ?? 0),
      });
    }
    prevNoteSnapshotRef.current = nextSnap;
    prevEdgeKeyRef.current = edgeKey;

    // Clean deleted note IDs from live maps
    const currentIdSet = new Set(p.notes.map((n) => n.id));
    for (const id of [...livePositionsRef.current.keys()]) {
      if (!currentIdSet.has(id)) {
        livePositionsRef.current.delete(id);
        liveVelocitiesRef.current.delete(id);
      }
    }

    // Build physics nodes: preserve pinned coordinates unconditionally; preserve
    // live unpinned positions & velocities for seamless momentum continuity.
    const placedForSeed: PhysicsCardNode[] = [];
    const physicsNodes: PhysicsCardNode[] = [];
    const brandNewNodes: PhysicsCardNode[] = [];

    for (const n of p.notes) {
      const d = dims.get(n.id)!;
      const isPinned = Boolean(n.pinned);
      const live = livePositionsRef.current.get(n.id);
      const vel = liveVelocitiesRef.current.get(n.id);

      if (isPinned) {
        const x = n.position?.x ?? live?.x ?? 0;
        const y = n.position?.y ?? live?.y ?? 0;
        const pNode: PhysicsCardNode = {
          id: n.id,
          x,
          y,
          vx: 0,
          vy: 0,
          width: d.width,
          height: d.height,
          pinned: true,
          hasSavedPosition: true,
          isNew: false,
          savedX: x,
          savedY: y,
        };
        physicsNodes.push(pNode);
        placedForSeed.push(pNode);
        continue;
      }

      if (justUnpinnedIds.has(n.id)) {
        const curX = live?.x ?? n.position?.x ?? 0;
        const curY = live?.y ?? n.position?.y ?? 0;
        const pNode: PhysicsCardNode = {
          id: n.id,
          x: curX,
          y: curY,
          vx: vel?.vx ?? 0,
          vy: vel?.vy ?? 0,
          width: d.width,
          height: d.height,
          pinned: false,
          hasSavedPosition: true,
          isNew: true,
          savedX: curX,
          savedY: curY,
        };
        physicsNodes.push(pNode);
        placedForSeed.push(pNode);
        continue;
      }

      if (brandNewIds.has(n.id)) {
        const pNode: PhysicsCardNode = {
          id: n.id,
          x: spawnCenterRef.current.x,
          y: spawnCenterRef.current.y,
          vx: 0,
          vy: 0,
          width: d.width,
          height: d.height,
          pinned: false,
          hasSavedPosition: false,
          isNew: true,
        };
        physicsNodes.push(pNode);
        brandNewNodes.push(pNode);
        continue;
      }

      const x = live?.x ?? n.position?.x ?? 0;
      const y = live?.y ?? n.position?.y ?? 0;
      const hasPos = Boolean(live || n.position);
      const pNode: PhysicsCardNode = {
        id: n.id,
        x,
        y,
        vx: vel?.vx ?? 0,
        vy: vel?.vy ?? 0,
        width: d.width,
        height: d.height,
        pinned: false,
        hasSavedPosition: hasPos,
        isNew: !hasPos,
        savedX: n.position?.x ?? x,
        savedY: n.position?.y ?? y,
      };
      physicsNodes.push(pNode);
      if (hasPos) placedForSeed.push(pNode);
    }

    // Spawn brand-new notes near the current view center (with a small 34-unit
    // angular offset when another card is already nearby) so push & pull motion
    // is clearly visible as the simulation pulls neighbors in or pushes apart.
    for (let bi = 0; bi < brandNewNodes.length; bi++) {
      const bNode = brandNewNodes[bi];
      const sc = spawnCenterRef.current;
      if (placedForSeed.length === 0) {
        bNode.x = sc.x;
        bNode.y = sc.y;
      } else {
        let hash = 2166136261;
        for (let ci = 0; ci < bNode.id.length; ci++) {
          hash ^= bNode.id.charCodeAt(ci);
          hash = Math.imul(hash, 16777619);
        }
        const baseAngle = ((hash >>> 0) / 4294967296) * Math.PI * 2;
        let bestX = sc.x + 34 * Math.cos(baseAngle);
        let bestY = sc.y + 34 * Math.sin(baseAngle);
        let bestScore = -Infinity;
        for (let k = 0; k < 8; k++) {
          const theta = baseAngle + (k * Math.PI * 2) / 8;
          const cx = sc.x + 34 * Math.cos(theta);
          const cy = sc.y + 34 * Math.sin(theta);
          let minD = Infinity;
          for (const other of placedForSeed) {
            minD = Math.min(minD, Math.hypot(cx - other.x, cy - other.y));
          }
          if (minD > bestScore) {
            bestScore = minD;
            bestX = cx;
            bestY = cy;
          }
        }
        bNode.x = bestX;
        bNode.y = bestY;
      }
      bNode.savedX = bNode.x;
      bNode.savedY = bNode.y;
      placedForSeed.push(bNode);
    }

    for (const pNode of physicsNodes) {
      if (!pNode.hasSavedPosition && !brandNewNodes.includes(pNode)) {
        seedPosition(pNode, placedForSeed, edges, 14);
        placedForSeed.push(pNode);
      }
    }

    // A pin change can reassign any floating card, including ones with no
    // visible edge to the changed pin. Only ordinary edits stay local.
    const pinsChanged = justUnpinnedIds.size > 0 ||
      p.notes.some(n => n.pinned && changedIds.has(n.id)) ||
      [...prevSnap].some(([id, prev]) => prev.pinned && !nextSnap.has(id));
    let activeIds: Set<string> | undefined;
    if (!isInitialMount && !pinsChanged && changedIds.size > 0) {
      activeIds = new Set(changedIds);
      for (const e of edges) {
        if (changedIds.has(e.source) && !nextSnap.get(e.target)?.pinned) activeIds.add(e.target);
        if (changedIds.has(e.target) && !nextSnap.get(e.source)?.pinned) activeIds.add(e.source);
      }
    }

    const commitPositions = (nodes: PhysicsCardNode[], notifySettled: boolean) => {
      const next: Record<string, PlanePos> = {};
      for (const n of nodes) {
        const pos = notifySettled
          ? {
              x: Math.round(n.x * 100) / 100,
              y: Math.round(n.y * 100) / 100,
            }
          : { x: n.x, y: n.y };
        next[n.id] = pos;
        livePositionsRef.current.set(n.id, pos);
        if (notifySettled || n.pinned) {
          liveVelocitiesRef.current.set(n.id, { vx: 0, vy: 0 });
        } else {
          liveVelocitiesRef.current.set(n.id, {
            vx: n.vx ?? 0,
            vy: n.vy ?? 0,
          });
        }
      }
      setPositions(next);
      if (notifySettled && p.onPositionsSettled) {
        const autoOnly: Record<string, PlanePos> = {};
        for (const n of nodes) {
          if (!n.pinned) autoOnly[n.id] = next[n.id];
        }
        p.onPositionsSettled(autoOnly);
      }
    };

    const reducedMotion =
      typeof matchMedia === "function" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (isInitialMount || reducedMotion || (!pinsChanged && changedIds.size === 0)) {
      const sim = new SpaceSimulation(physicsNodes, edges, {
        pinCandidates: p.pinCandidates,
        mode: "instant",
        nodeDistanceScale: p.nodeDistance ?? 1,
        activeIds,
        maxTicks: 160,
      });
      sim.settleAll(isInitialMount ? 90 : 160);
      commitPositions(sim.nodes, !isInitialMount);
      return;
    }

    // Animated zero-G space drift: frame-rate-independent dtScale across
    // 60Hz/120Hz displays, preserving momentum and softly fading threads.
    clearTimeout(settleFadeTimerRef.current);
    setSettlingIds(new Set(activeIds ?? changedIds));

    const sim = new SpaceSimulation(physicsNodes, edges, {
      pinCandidates: p.pinCandidates,
      mode: "space",
      nodeDistanceScale: p.nodeDistance ?? 1,
      activeIds,
    });

    commitPositions(sim.nodes, false);

    let lastFrameTime = performance.now();
    const animate = (now: number) => {
      const dtScale = Math.min(2.0, Math.max(0.25, (now - lastFrameTime) / 16.667));
      lastFrameTime = now;
      sim.step(dtScale);
      if (sim.settled) {
        commitPositions(sim.nodes, true);
        settleFadeTimerRef.current = window.setTimeout(() => {
          setSettlingIds(new Set());
        }, 1400);
        return;
      }
      commitPositions(sim.nodes, false);
      simFrameRef.current = requestAnimationFrame(animate);
    };
    simFrameRef.current = requestAnimationFrame(animate);

    return () => {
      if (!kingSimActiveRef.current) {
        cancelAnimationFrame(simFrameRef.current);
      }
    };
  }, [p.notes, edges, p.pinCandidates, p.emptySpace]);

  useLayoutEffect(() => {
    const req = p.autoPlaceRequest;
    if (
      !req ||
      req.seq === handledAutoPlaceSeqRef.current ||
      !p.notes.length
    ) {
      return;
    }
    handledAutoPlaceSeqRef.current = req.seq;
    cancelAnimationFrame(simFrameRef.current);
    clearTimeout(settleFadeTimerRef.current);

    const kingIdSet = new Set(req.kingIds);
    const buttons = cardList.current?.children;
    const physicsNodes: PhysicsCardNode[] = p.notes.map((n, i) => {
      const button = buttons?.[i] as HTMLButtonElement | undefined;
      const fallback = estimateCardDimensions(n.previewText ?? n.text);
      const width = button?.offsetWidth
        ? Math.max(24, button.offsetWidth / fullScale)
        : fallback.width;
      const height = button?.offsetHeight
        ? Math.max(18, button.offsetHeight / fullScale)
        : fallback.height;
      measuredDimsRef.current.set(n.id, { width, height });

      const live = livePositionsRef.current.get(n.id);
      const vel = liveVelocitiesRef.current.get(n.id);
      const x = live?.x ?? n.position?.x ?? 0;
      const y = live?.y ?? n.position?.y ?? 0;
      return {
        id: n.id,
        x,
        y,
        vx: vel?.vx ?? 0,
        vy: vel?.vy ?? 0,
        width,
        height,
        pinned: Boolean(n.pinned),
        hasSavedPosition: true,
        isNew: false,
        savedX: x,
        savedY: y,
      };
    });

    const reducedMotion =
      typeof matchMedia === "function" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches;

    const sim = new SpaceSimulation(physicsNodes, edges, {
      pinCandidates: p.pinCandidates,
      mode: reducedMotion ? "instant" : "space",
      nodeDistanceScale: p.nodeDistance ?? 1,
      kingAutoPlace: {
        kingIds: kingIdSet,
        kingEdges: req.kingEdges,
        kingDistanceScale: req.kingDistance ?? p.kingDistance ?? 1,
      },
    });

    const finalizeKingPlace = (nodes: PhysicsCardNode[]) => {
      kingSimActiveRef.current = false;
      const nextPos: Record<string, PlanePos> = {};
      const kingUpdates: Array<{ id: string; date: string; x: number; y: number }> = [];
      const autoPositions: Record<string, PlanePos> = {};
      const nextSnap = new Map(prevNoteSnapshotRef.current);

      for (const node of nodes) {
        const rx = Math.round(node.x * 100) / 100;
        const ry = Math.round(node.y * 100) / 100;
        const pos = { x: rx, y: ry };
        nextPos[node.id] = pos;
        livePositionsRef.current.set(node.id, pos);
        liveVelocitiesRef.current.set(node.id, { vx: 0, vy: 0 });

        const note = p.notes.find((m) => m.id === node.id);
        if (note) {
          nextSnap.set(node.id, {
            text: note.text,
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

      if (reducedMotion) {
        setSettlingIds(new Set());
        setActiveKingEdges([]);
      } else {
        settleFadeTimerRef.current = window.setTimeout(() => {
          setSettlingIds(new Set());
          setActiveKingEdges([]);
        }, 1400);
      }
    };

    if (reducedMotion) {
      sim.settleAll();
      finalizeKingPlace(sim.nodes);
      return;
    }

    kingSimActiveRef.current = true;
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
      const nextPos: Record<string, PlanePos> = {};
      for (const node of sim.nodes) {
        const pos = { x: node.x, y: node.y };
        nextPos[node.id] = pos;
        livePositionsRef.current.set(node.id, pos);
        liveVelocitiesRef.current.set(node.id, {
          vx: node.vx ?? 0,
          vy: node.vy ?? 0,
        });
      }
      setPositions(nextPos);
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
      !p.notes.length ||
      dragRef.current ||
      kingSimActiveRef.current ||
      !p.notes.some((n) => !n.pinned)
    ) {
      return;
    }

    cancelAnimationFrame(simFrameRef.current);
    const buttons = cardList.current?.children;
    const physicsNodes: PhysicsCardNode[] = p.notes.map((n, i) => {
      const button = buttons?.[i] as HTMLButtonElement | undefined;
      const fallback = estimateCardDimensions(n.previewText ?? n.text);
      const width = button?.offsetWidth
        ? Math.max(24, button.offsetWidth / fullScale)
        : fallback.width;
      const height = button?.offsetHeight
        ? Math.max(18, button.offsetHeight / fullScale)
        : fallback.height;
      measuredDimsRef.current.set(n.id, { width, height });

      const live = livePositionsRef.current.get(n.id);
      const vel = liveVelocitiesRef.current.get(n.id);
      const x = live?.x ?? n.position?.x ?? 0;
      const y = live?.y ?? n.position?.y ?? 0;
      return {
        id: n.id,
        x,
        y,
        vx: n.pinned ? 0 : (vel?.vx ?? 0),
        vy: n.pinned ? 0 : (vel?.vy ?? 0),
        width,
        height,
        pinned: Boolean(n.pinned),
        hasSavedPosition: true,
        isNew: false,
        savedX: x,
        savedY: y,
      };
    });

    const reducedMotion =
      typeof matchMedia === "function" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches;

    const sim = new SpaceSimulation(physicsNodes, edges, {
      pinCandidates: p.pinCandidates,
      mode: reducedMotion ? "instant" : "space",
      nodeDistanceScale: nextDist,
      rebalanceSpacing: true,
    });

    const commitRebalance = (nodes: PhysicsCardNode[], notifySettled: boolean) => {
      const next: Record<string, PlanePos> = {};
      for (const n of nodes) {
        const pos = notifySettled
          ? {
              x: Math.round(n.x * 100) / 100,
              y: Math.round(n.y * 100) / 100,
            }
          : { x: n.x, y: n.y };
        next[n.id] = pos;
        livePositionsRef.current.set(n.id, pos);
        if (notifySettled || n.pinned) {
          liveVelocitiesRef.current.set(n.id, { vx: 0, vy: 0 });
        } else {
          liveVelocitiesRef.current.set(n.id, {
            vx: n.vx ?? 0,
            vy: n.vy ?? 0,
          });
        }
      }
      setPositions(next);
      if (notifySettled && p.onPositionsSettled) {
        const autoOnly: Record<string, PlanePos> = {};
        for (const n of nodes) {
          if (!n.pinned) autoOnly[n.id] = next[n.id];
        }
        p.onPositionsSettled(autoOnly);
      }
    };

    if (reducedMotion) {
      sim.settleAll();
      commitRebalance(sim.nodes, true);
      return;
    }

    let lastFrameTime = performance.now();
    const animateRebalance = (now: number) => {
      if (kingSimActiveRef.current || dragRef.current) return;
      const dtScale = Math.min(2.0, Math.max(0.25, (now - lastFrameTime) / 16.667));
      lastFrameTime = now;
      sim.step(dtScale);
      if (sim.settled) {
        commitRebalance(sim.nodes, true);
        return;
      }
      commitRebalance(sim.nodes, false);
      simFrameRef.current = requestAnimationFrame(animateRebalance);
    };
    simFrameRef.current = requestAnimationFrame(animateRebalance);

    return () => {
      if (!kingSimActiveRef.current) {
        cancelAnimationFrame(simFrameRef.current);
      }
    };
  }, [p.nodeDistance]);

  const inspecting = p.preview?.id || hover || p.selected || draggingId;

  const coords = displayed.map((n) => {
    const pos = positions[n.id] ?? n.position ?? { x: 0, y: 0 };
    return {
      n,
      pos,
      x: size.w / 2 + pos.x * fullScale,
      y: size.h / 2 - pos.y * fullScale,
    };
  });
  const byId = new Map(coords.map((v) => [v.n.id, v]));

  function buildDragSimNodes(
    draggedId: string,
    nextX: number,
    nextY: number,
  ): PhysicsCardNode[] {
    return p.notes.map((n) => {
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

    const nextMap: Record<string, PlanePos> = {};
    for (const rn of drag.sim.nodes) {
      const pos = { x: rn.x, y: rn.y };
      nextMap[rn.id] = pos;
      livePositionsRef.current.set(rn.id, pos);
      liveVelocitiesRef.current.set(
        rn.id,
        rn.pinned ? { vx: 0, vy: 0 } : { vx: rn.vx ?? 0, vy: rn.vy ?? 0 },
      );
    }
    setPositions(nextMap);
    drag.simFrame = requestAnimationFrame(stepInteractiveDragPhysics);
  }

  return (
    <div
      ref={area}
      className="plane space-map"
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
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
        {!displayed.length && (
          <div className="empty-location">
            {p.emptySpace ? (
              <>
                <span>This Space is empty</span>
                <span>Press Enter to write your first note</span>
              </>
            ) : <span>No notes in view</span>}
          </div>
        )}
        {p.stars &&
          p.clusters.map((c) => {
            const group = coords.filter((a) => a.n.clusterId === c.id);
            if (group.length < 2) return null;
            return (
              <div
                key={c.id}
                aria-hidden="true"
                className="region-glow"
                style={{
                  left: group.reduce((sum, a) => sum + a.x, 0) / group.length,
                  top: group.reduce((sum, a) => sum + a.y, 0) / group.length,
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
            if (
              activeKingEdges.some(
                (ke) =>
                  (ke.source === e.source && ke.target === e.target) ||
                  (ke.source === e.target && ke.target === e.source),
              )
            ) {
              return null;
            }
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
            const cluster = p.clusters.find((c) => c.id === n.clusterId);
            const isDragging = draggingId === n.id;
            return (
              <button
                key={n.id}
                ref={p.preview?.id === n.id ? previewCard : undefined}
                data-note-id={n.id}
                className={
                  "glassnote" +
                  (p.selected === n.id ? " selected" : "") +
                  (p.preview?.id === n.id ? " search-focus" : "") +
                  (n.pinned ? " pinned" : "") +
                  (isDragging ? " dragging" : "")
                }
                onPointerDown={(e) => {
                  if (e.button !== 0 || i >= p.notes.length) return;
                  e.stopPropagation();
                  if (kingSimActiveRef.current) {
                    kingSimActiveRef.current = false;
                    setActiveKingEdges([]);
                    cancelAnimationFrame(simFrameRef.current);
                  }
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
                    cancelAnimationFrame(simFrameRef.current);
                    setManual(cameraRef.current);
                    setDraggingId(n.id);
                    drag.sim = new SpaceSimulation(
                      buildDragSimNodes(n.id, drag.lastX, drag.lastY),
                      edges,
                      {
                        mode: "space",
                        pinCandidates: p.pinCandidates,
                        nodeDistanceScale: p.nodeDistance ?? 1,
                        existingAnchor: 0.00015,
                      },
                    );
                    drag.lastFrameTime = performance.now();
                    drag.simFrame = requestAnimationFrame(stepInteractiveDragPhysics);
                  }
                }}
                onPointerUp={(e) => {
                  const drag = dragRef.current;
                  if (!drag || drag.id !== n.id || drag.pointerId !== e.pointerId)
                    return;
                  cancelAnimationFrame(drag.simFrame);
                  dragRef.current = null;
                  setDraggingId("");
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
                onPointerCancel={(e) => {
                  const drag = dragRef.current;
                  if (!drag || drag.id !== n.id) return;
                  cancelAnimationFrame(drag.simFrame);
                  dragRef.current = null;
                  setDraggingId("");
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                }}
                onClick={() => {
                  if (suppressClickIdRef.current === n.id) {
                    suppressClickIdRef.current = "";
                    return;
                  }
                  p.pick(n);
                }}
                onPointerEnter={() => setHover(n.id)}
                onPointerLeave={() => setHover("")}
                onFocus={() => setHover(n.id)}
                onBlur={() => setHover("")}
                title={
                  n.pinned
                    ? `${previews[i]}\n\nPinned position (click corner dot or Alt+click to let float)`
                    : previews[i]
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
                      title="Pinned position — click to let float"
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
      </CameraLayer>
    </div>
  );
}
