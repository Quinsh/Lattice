import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MapProps } from "./Map";
import type { AtomicNote, SemanticEdge } from "./engine/semanticEngine";
import {
  DaySimulation,
  seedPosition,
  type PhysicsCardNode,
} from "./engine/physics2d";
import { cardBounds, cardSize, estimateCardDimensions } from "./cards";
import { calendarPoint, monthInfo } from "./calendarPlane";
import { calendarPreview } from "./calendarPreview";
import {
  createStars,
  advanceStar,
  animateStars,
  createCurrent,
  wrap,
} from "./stars";

type Size = { w: number; h: number };
type Camera = { x: number; y: number; z: number; zoom: number };
type PlanePos = { x: number; y: number };
const emptyNotes: AtomicNote[] = [];
// At full day scale, two CSS pixels represent one engine coordinate unit.
const fullScale = 2;
const DRAG_THRESHOLD_PX = 5;

function computeDayCamera(
  date: string,
  allNodes: AtomicNote[],
  size: Size,
  zoom: number,
): Camera {
  const home = calendarPoint(date);
  const dayNotes = allNodes.filter((n) => n.date === date);
  if (!dayNotes.length) {
    return { ...home, zoom };
  }
  const sized = dayNotes.map((n) => {
    const dims = estimateCardDimensions(n.previewText ?? n.text);
    return {
      ...n,
      position: n.position ?? { x: 0, y: 0, z: 0 },
      width: dims.width,
      height: dims.height,
    };
  });
  const bounds = cardBounds(sized);
  const fitZoom = Math.min(
    1,
    (size.w * 0.92) / Math.max(1, bounds.width * fullScale),
    (size.h * 0.88) / Math.max(1, bounds.height * fullScale),
  );
  return {
    x: home.x + (bounds.x * fullScale) / Math.max(1, size.w),
    y: home.y - (bounds.y * fullScale) / Math.max(1, size.h),
    z: home.z,
    zoom: fitZoom * zoom,
  };
}

// The particles stay mounted during travel. Their small displacement provides
// a distant frame of reference for the much closer note planes.
function Sky({
  size,
  enabled,
  pan,
  depth,
}: {
  size: Size;
  enabled: boolean;
  pan: { x: number; y: number };
  depth: number;
}) {
  const dust = useRef<HTMLCanvasElement>(null),
    panRef = useRef(pan),
    depthRef = useRef(depth);
  depthRef.current = depth;
  const lastPan = useRef({ ...pan, depth });
  if (lastPan.current.depth === depth) {
    panRef.current = {
      x: panRef.current.x + pan.x - lastPan.current.x,
      y: panRef.current.y + pan.y - lastPan.current.y,
    };
  }
  lastPan.current = { ...pan, depth };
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
    let previousDepth = depthRef.current;
    return animateStars((time, dt) => {
      const travel = dt
        ? Math.max(-0.09, Math.min(0.09, depthRef.current - previousDepth))
        : 0;
      previousDepth = depthRef.current;
      const flow = current(time, dt);
      ctx.clearRect(0, 0, w, h);
      for (const star of stars) {
        advanceStar(star, flow, dt, w, h);
        const parallax = 0.12 + 0.22 * star.depth;
        // Project a sparse volume around the eye. Closer particles sweep out
        // faster, with short radial trails only while moving through depth.
        const distance =
          0.35 + wrap(star.z * 2.2 - depthRef.current * 1.4, 2.2);
        const px =
          wrap(w * star.x + star.dx + panRef.current.x * parallax, w) - w / 2;
        const py =
          wrap(h * star.y + star.dy + panRef.current.y * parallax, h) - h / 2;
        const x = w / 2 + (px * 2.4) / distance,
          y = h / 2 + (py * 2.4) / distance;
        const alpha =
          (0.18 + 0.53 * star.depth) *
          Math.min(1, (distance - 0.35) * 5, (2.55 - distance) * 5);
        ctx.fillStyle = "rgba(235,237,244," + alpha + ")";
        if (Math.abs(travel) > 0.0001) {
          const lastDistance = distance + travel * 1.4;
          ctx.strokeStyle = "rgba(235,237,244," + alpha * 0.7 + ")";
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.moveTo(
            w / 2 + (px * 2.4) / lastDistance,
            h / 2 + (py * 2.4) / lastDistance,
          );
          ctx.lineTo(x, y);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(
          x,
          y,
          Math.min(1.7, ((0.45 + 0.6 * star.depth) / distance) * 1.5),
          0,
          7,
        );
        ctx.fill();
      }
    });
  }, [size, enabled]);
  return <canvas ref={dust} aria-hidden="true" />;
}

type DayProps = Pick<
  MapProps,
  | "clusters"
  | "selected"
  | "edges"
  | "pick"
  | "stars"
  | "onPinNote"
  | "onUnpinNote"
  | "onPositionsSettled"
  | "autoPlaceRequest"
  | "onKingAutoPlaceSettled"
  | "nodeDistance"
  | "kingDistance"
> & {
  notes: AtomicNote[];
  size: Size;
  date: string;
  cameraZoom: number;
  canDrag: boolean;
  spawnX: number;
  spawnY: number;
};

const DayRegion = memo(function DayRegion(p: DayProps) {
  const [hover, setHover] = useState("");
  const [draggingId, setDraggingId] = useState("");
  const [settlingIds, setSettlingIds] = useState<Set<string>>(() => new Set());
  const [activeKingEdges, setActiveKingEdges] = useState<SemanticEdge[]>([]);
  const cardList = useRef<HTMLDivElement>(null);
  const previews = useMemo(
    () => p.notes.map((n) => calendarPreview(n.previewText ?? n.text)),
    [p.notes],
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
  const prevDateRef = useRef<string>(p.date);
  const hasMountedDayRef = useRef<boolean>(false);
  const simFrameRef = useRef<number>(0);
  const settleFadeTimerRef = useRef<number>(0);
  const handledAutoPlaceSeqRef = useRef<number>(0);
  const kingSimActiveRef = useRef<boolean>(false);
  const prevNodeDistanceRef = useRef<number>(p.nodeDistance ?? 1);
  const prevNodeDistanceDateRef = useRef<string>(p.date);
  const spawnCenterRef = useRef<PlanePos>({ x: p.spawnX, y: p.spawnY });
  spawnCenterRef.current = { x: p.spawnX, y: p.spawnY };

  const dragRef = useRef<{
    id: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
    lastX: number;
    lastY: number;
    sim: DaySimulation | null;
    lastFrameTime: number;
    simFrame: number;
  } | null>(null);
  const suppressClickIdRef = useRef<string>("");

  const dayEdges = useMemo(() => {
    const ids = new Set(p.notes.map((n) => n.id));
    return p.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  }, [p.notes, p.edges]);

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
    if (prevDateRef.current !== p.date) {
      prevDateRef.current = p.date;
      hasMountedDayRef.current = false;
      kingSimActiveRef.current = false;
      livePositionsRef.current.clear();
      liveVelocitiesRef.current.clear();
      prevNoteSnapshotRef.current.clear();
      prevEdgeKeyRef.current = "";
      setSettlingIds(new Set());
      setActiveKingEdges([]);
    }

    if (kingSimActiveRef.current) {
      return;
    }

    cancelAnimationFrame(simFrameRef.current);

    if (!p.notes.length) {
      hasMountedDayRef.current = true;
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

    const edgeKey = dayEdges
      .map((e) => `${e.source}:${e.target}:${e.similarity.toFixed(3)}`)
      .sort()
      .join("|");

    const prevSnap = prevNoteSnapshotRef.current;
    const isInitialMount = !hasMountedDayRef.current;
    hasMountedDayRef.current = true;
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
        if (prev.pinned && !isPinned) {
          justUnpinnedIds.add(n.id);
          changedIds.add(n.id);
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
      for (const e of dayEdges) {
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
        seedPosition(pNode, placedForSeed, dayEdges, 14);
        placedForSeed.push(pNode);
      }
    }

    // Expand active neighborhood to 1-hop semantic neighbors of changed cards
    let activeIds: Set<string> | undefined;
    if (!isInitialMount && changedIds.size > 0) {
      activeIds = new Set(changedIds);
      for (const e of dayEdges) {
        if (changedIds.has(e.source)) activeIds.add(e.target);
        if (changedIds.has(e.target)) activeIds.add(e.source);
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

    if (isInitialMount || reducedMotion || changedIds.size === 0) {
      const sim = new DaySimulation(physicsNodes, dayEdges, {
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

    const sim = new DaySimulation(physicsNodes, dayEdges, {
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
  }, [p.notes, dayEdges, p.date]);

  useLayoutEffect(() => {
    const req = p.autoPlaceRequest;
    if (
      !req ||
      req.date !== p.date ||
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

    const sim = new DaySimulation(physicsNodes, dayEdges, {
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
        if (kingIdSet.has(node.id)) {
          kingUpdates.push({ id: node.id, date: p.date, x: rx, y: ry });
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
  }, [p.autoPlaceRequest, p.date]);

  useLayoutEffect(() => {
    const nextDist = p.nodeDistance ?? 1;
    if (prevNodeDistanceDateRef.current !== p.date) {
      prevNodeDistanceDateRef.current = p.date;
      prevNodeDistanceRef.current = nextDist;
      return;
    }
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

    const sim = new DaySimulation(physicsNodes, dayEdges, {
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
  }, [p.nodeDistance, p.date]);

  const inspecting = hover || p.selected || draggingId;

  const coords = p.notes.map((n) => {
    const pos = positions[n.id] ?? n.position ?? { x: 0, y: 0 };
    return {
      n,
      pos,
      x: p.size.w / 2 + pos.x * fullScale,
      y: p.size.h / 2 - pos.y * fullScale,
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
    <>
      {!p.notes.length && (
        <div className="empty-location">
          <time>
            {new Date(p.date + "T12:00:00").toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
            })}
          </time>
          <span>No notes in view</span>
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
        {dayEdges.map((e) => {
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
        {p.notes.map((n, i) => {
          const center = byId.get(n.id);
          const cluster = p.clusters.find((c) => c.id === n.clusterId);
          const isDragging = draggingId === n.id;
          return (
            <button
              key={n.id}
              data-note-id={n.id}
              data-screen-x={center?.x ?? p.size.w / 2}
              data-screen-y={center?.y ?? p.size.h / 2}
              className={
                "glassnote" +
                (p.selected === n.id ? " selected" : "") +
                (n.pinned ? " pinned" : "") +
                (isDragging ? " dragging" : "")
              }
              onPointerDown={(e) => {
                if (!p.canDrag || e.button !== 0) return;
                e.stopPropagation();
                kingSimActiveRef.current = false;
                setActiveKingEdges([]);
                cancelAnimationFrame(simFrameRef.current);
                const cur = center?.pos ?? { x: 0, y: 0 };
                dragRef.current = {
                  id: n.id,
                  pointerId: e.pointerId,
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  originX: cur.x,
                  originY: cur.y,
                  moved: false,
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
                const scaleFactor = Math.max(0.05, p.cameraZoom * fullScale);
                const nextX = drag.originX + dxPx / scaleFactor;
                const nextY = drag.originY - dyPx / scaleFactor;
                drag.lastX = Math.round(nextX * 100) / 100;
                drag.lastY = Math.round(nextY * 100) / 100;
                if (!drag.moved) {
                  drag.moved = true;
                  setDraggingId(n.id);
                  drag.sim = new DaySimulation(
                    buildDragSimNodes(n.id, drag.lastX, drag.lastY),
                    dayEdges,
                    {
                      mode: "space",
                      nodeDistanceScale: p.nodeDistance ?? 1,
                      activeIds: new Set([n.id]),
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
                const clickedPinDot =
                  (e.target as HTMLElement | null)?.closest(".pin-dot") !== null;
                if ((e.altKey || clickedPinDot) && n.pinned && p.onUnpinNote) {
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
                  transform: `translate3d(${(center?.x ?? p.size.w / 2).toFixed(3)}px, ${(center?.y ?? p.size.h / 2).toFixed(3)}px, 0) translate(-50%, -50%)`,
                  "--tone": cluster?.color || "#c7ccde",
                } as React.CSSProperties
              }
            >
              <span className="card-head">
                <span className="cardmark" aria-hidden="true">
                  {n.isTask ? (n.isCompleted ? "☑" : "□") : "•"}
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
    </>
  );
});

export default function CalendarMap(
  p: MapProps & {
    date: string;
    overview: boolean;
    visit: (date: string) => void;
  },
) {
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 960, h: 640 });
  const home = calendarPoint(p.date);
  const nodesRef = useRef(p.nodes);
  nodesRef.current = p.nodes;

  const targetView = () =>
    p.overview
      ? { x: 3, y: 2.5, z: home.z, zoom: 0.135 }
      : computeDayCamera(p.date, nodesRef.current, size, p.zoom);

  const initial = useMemo(
    () =>
      p.overview
        ? { x: 3, y: 2.5, z: home.z, zoom: 0.135 }
        : computeDayCamera(p.date, p.nodes, size, p.zoom),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [camera, setCamera] = useState<Camera>(initial),
    live = useRef(initial),
    animation = useRef(0);
  const flight = useRef<{
    start: number;
    end: number;
    anchors: Map<number, { x: number; y: number }>;
  } | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const initialFitDoneRef = useRef(false);

  const notesByDate = useMemo(() => {
    const groups = new Map<string, AtomicNote[]>();
    for (const n of p.nodes) {
      let group = groups.get(n.date);
      if (!group) {
        group = [];
        groups.set(n.date, group);
      }
      group.push(n);
    }
    return groups;
  }, [p.nodes]);

  function move(view: Camera) {
    live.current = view;
    setCamera(view);
  }

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setSize({ w: entry.contentRect.width, h: entry.contentRect.height }),
    );
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);

  // Perform one initial fit once workspace notes finish loading, then keep
  // the viewport steady during local edits, drags, and physics settling.
  const hasNotesForDay = (notesByDate.get(p.date)?.length ?? 0) > 0;
  useLayoutEffect(() => {
    if (!hasNotesForDay || initialFitDoneRef.current) return;
    initialFitDoneRef.current = true;
    const to = targetView();
    cancelAnimationFrame(animation.current);
    flight.current = null;
    move(to);
  }, [hasNotesForDay, p.date, size]);

  useLayoutEffect(() => {
    const from = live.current,
      to = targetView();
    const previous = flight.current;
    const leaving = Math.round(from.z);
    if (from.z !== to.z) {
      const anchors = new Map(previous?.anchors);
      if (!previous || Number.isInteger(from.z))
        anchors.set(leaving, { x: from.x, y: from.y });
      anchors.set(to.z, { x: to.x, y: to.y });
      flight.current = {
        start:
          leaving === to.z && previous
            ? previous.start === to.z
              ? previous.end
              : previous.start
            : leaving,
        end: to.z,
        anchors,
      };
    } else flight.current = null;
    const start = performance.now(),
      duration = from.z === to.z ? 540 : 1150;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    function finish() {
      cancelAnimationFrame(animation.current);
      flight.current = null;
      move(to);
    }
    function frame(now: number) {
      const t = Math.min(1, (now - start) / duration);
      // Quintic easing gives both ends zero velocity and acceleration.
      const k = t * t * t * (10 + t * (-15 + 6 * t));
      const blend = (a: number, b: number) => a + (b - a) * k;
      move({
        x: blend(from.x, to.x),
        y: blend(from.y, to.y),
        z: blend(from.z, to.z),
        zoom: blend(from.zoom, to.zoom),
      });
      if (t < 1) animation.current = requestAnimationFrame(frame);
      else finish();
    }
    if (
      reduced.matches ||
      (from.x === to.x &&
        from.z === to.z &&
        from.y === to.y &&
        from.zoom === to.zoom)
    )
      finish();
    else animation.current = requestAnimationFrame(frame);
    reduced.addEventListener("change", finish);
    return () => {
      cancelAnimationFrame(animation.current);
      reduced.removeEventListener("change", finish);
    };
  }, [p.date, p.reset, p.zoom, p.overview]);

  useEffect(() => {
    if (!p.focus) return;
    const card = area.current?.querySelector<HTMLButtonElement>(
      `.current-day [data-note-id="${CSS.escape(p.focus.id)}"]`,
    );
    if (!card) return;
    // Date travel takes precedence when opening a result from another day.
    const center = calendarPoint(p.date);
    if (Math.abs(live.current.z - center.z) > 0.01) return;
    cancelAnimationFrame(animation.current);
    const sx = Number(card.dataset.screenX ?? size.w / 2);
    const sy = Number(card.dataset.screenY ?? size.h / 2);
    move({
      ...live.current,
      x: center.x + (sx / size.w - 0.5) * 0.55,
      y: center.y + (sy / size.h - 0.5) * 0.55,
    });
  }, [p.focus]);

  useEffect(() => {
    const el = area.current!;
    function scroll(e: WheelEvent) {
      e.preventDefault();
      if (!Number.isInteger(live.current.z)) return;
      cancelAnimationFrame(animation.current);
      move({
        ...live.current,
        zoom: Math.min(
          5,
          Math.max(0.4, live.current.zoom * Math.exp(-e.deltaY * 0.002)),
        ),
      });
    }
    el.addEventListener("wheel", scroll, { passive: false });
    return () => el.removeEventListener("wheel", scroll);
  }, []);

  const layers = [];
  const transition = flight.current;
  const visibleMonths = transition
    ? [...new Set([transition.start, transition.end])]
    : [Math.round(camera.z)];
  const perspective = Math.max(650, size.h);
  for (const z of visibleMonths) {
    const span = transition
      ? Math.max(1, Math.abs(transition.end - transition.start))
      : 1;
    const depth = (z - camera.z) / span;
    const distance = 1 + depth * 2.8;
    if (distance < 0.09) continue;
    const opacity = Math.min(
      1,
      Math.max(0, (distance - 0.09) / 0.56),
      Math.max(0, (1 - Math.abs(depth)) * 10),
    );
    if (opacity <= 0) continue;
    const month = monthInfo(z),
      magnification = camera.zoom / distance;
    const center = transition?.anchors.get(z) ?? camera;
    const reach = 0.5 + 0.5 / magnification;
    const regions = [];
    const miniature = camera.zoom < 0.33;
    if (miniature) {
      ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].forEach(
        (label, col) => {
          regions.push(
            <span
              key={label}
              className="weekday-landmark"
              style={{
                left: (col - center.x + 0.5) * size.w,
                top: -center.y * size.h,
              }}
            >
              {label}
            </span>,
          );
        },
      );
    }
    for (let index = 0; index < month.days; index++) {
      const slot = month.firstColumn + index,
        col = slot % 7,
        row = Math.floor(slot / 7);
      const dx = col - center.x,
        dy = row - center.y;
      if (Math.abs(dx) >= reach || Math.abs(dy) >= reach) continue;
      const date = month.key + "-" + String(index + 1).padStart(2, "0");
      const notes = notesByDate.get(date) ?? emptyNotes;

      regions.push(
        <div
          key={date}
          className={
            "day-region" +
            (miniature ? " miniature" : "") +
            (date === p.date ? " current-day" : "")
          }
          data-column={col}
          data-row={row}
          data-date={date}
          style={{
            transform: "translate(" + dx * size.w + "px," + dy * size.h + "px)",
          }}
        >
          {miniature ? (
            <button
              className="cell-target"
              aria-label={"Open " + date}
              onClick={() => p.visit(date)}
            >
              <strong>{index + 1}</strong>
              {!!notes.length && (
                <small>
                  {notes.length} {notes.length === 1 ? "note" : "notes"}
                </small>
              )}
            </button>
          ) : (
            <DayRegion
              notes={notes}
              size={size}
              date={date}
              clusters={p.clusters}
              edges={p.edges}
              selected={p.selected}
              pick={p.pick}
              stars={p.stars}
              cameraZoom={camera.zoom}
              canDrag={!transition && Math.abs(depth) < 0.001}
              spawnX={Math.max(
                -320,
                Math.min(
                  320,
                  Math.round(((center.x - col) * size.w) / fullScale / 8) * 8,
                ),
              )}
              spawnY={Math.max(
                -320,
                Math.min(
                  320,
                  Math.round(-((center.y - row) * size.h) / fullScale / 8) * 8,
                ),
              )}
              onPinNote={p.onPinNote}
              onUnpinNote={p.onUnpinNote}
              onPositionsSettled={p.onPositionsSettled}
              autoPlaceRequest={p.autoPlaceRequest}
              onKingAutoPlaceSettled={p.onKingAutoPlaceSettled}
              nodeDistance={p.nodeDistance}
              kingDistance={p.kingDistance}
            />
          )}
        </div>,
      );
    }
    layers.push(
      <div
        key={z}
        className="month-plane"
        data-month={month.key}
        style={{
          transform: `translateZ(${-depth * 2.8 * perspective}px) scale(${camera.zoom})`,
          opacity,
          zIndex: depth < 0 ? 2 : 1,
          pointerEvents: Math.abs(depth) < 0.001 ? "auto" : "none",
        }}
      >
        {regions}
      </div>,
    );
  }
  return (
    <div
      className={"plane calendar-map" + (p.grid ? " with-grid" : "")}
      ref={area}
      onPointerDown={(e) => {
        if (
          (e.target as Element).closest("button") ||
          !Number.isInteger(live.current.z)
        )
          return;
        cancelAnimationFrame(animation.current);
        drag.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const dx = e.clientX - drag.current.x,
          dy = e.clientY - drag.current.y;
        drag.current = { x: e.clientX, y: e.clientY };
        const c = live.current;
        move({
          ...c,
          x: c.x - dx / (size.w * c.zoom),
          y: c.y - dy / (size.h * c.zoom),
        });
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      <Sky
        size={size}
        enabled={p.stars}
        depth={camera.z}
        pan={{ x: -camera.x * size.w, y: -camera.y * size.h }}
      />
      <div className="month-volume" style={{ perspective }}>
        {layers}
      </div>
    </div>
  );
}
