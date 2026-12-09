import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MapProps } from "./Map";
import type { AtomicNote } from "./engine/semanticEngine";
import { cardBounds, cardSize, spaceCards } from "./cards";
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
type DayLayout = { nodes: AtomicNote[]; bounds: ReturnType<typeof cardBounds> };
const emptyDay: DayLayout = { nodes: [], bounds: cardBounds([]) };
// At full day scale, two CSS pixels represent one engine coordinate unit.
const fullScale = 2;
function localScale(layout: DayLayout, size: Size) {
  return Math.min(
    (size.w * 0.92) / layout.bounds.width,
    (size.h * 0.88) / layout.bounds.height,
    fullScale,
  );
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
  "clusters" | "selected" | "edges" | "pick" | "stars"
> & { notes: AtomicNote[]; size: Size; date: string };
const DayRegion = memo(function DayRegion(p: DayProps) {
  const [hover, setHover] = useState("");
  const cardList = useRef<HTMLDivElement>(null);
  const previews = useMemo(
    () => p.notes.map((n) => calendarPreview(n.previewText ?? n.text)),
    [p.notes],
  );
  const [layout, setLayout] = useState<DayLayout>(emptyDay);
  useLayoutEffect(() => {
    if (!p.notes.length) {
      setLayout(emptyDay);
      return;
    }
    // offset dimensions give intrinsic card sizes before the map's zoom transforms.
    const buttons = cardList.current!.children;
    const measured = p.notes.map((note, i) => {
      const button = buttons[i] as HTMLButtonElement;
      return {
        ...note,
        width: button.offsetWidth / fullScale,
        height: button.offsetHeight / fullScale,
      };
    });
    const placed = spaceCards(measured);
    setLayout({ nodes: placed, bounds: cardBounds(placed) });
  }, [p.notes]);
  const inspecting = hover || p.selected;
  const { nodes, bounds } = layout;
  const scale = localScale(layout, p.size);
  const coords = nodes.map((n) => ({
    n,
    x: p.size.w / 2 + (n.position!.x - bounds.x) * scale,
    y: p.size.h / 2 + (bounds.y - n.position!.y) * scale,
  }));
  const byId = new Map(coords.map((v) => [v.n.id, v]));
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
          if (!group.length) return null;
          return (
            <div
              key={c.id}
              aria-hidden="true"
              className="region-glow"
              style={{
                left: group.reduce((sum, a) => sum + a.x, 0) / group.length,
                top: group.reduce((sum, a) => sum + a.y, 0) / group.length,
                width: Math.min(410, cardSize * scale * 3.3),
                background:
                  "radial-gradient(circle," + c.color + "0e,transparent 70%)",
              }}
            />
          );
        })}
      <svg className="threads" aria-hidden="true">
        {p.edges.map((e) => {
          if (e.source !== inspecting && e.target !== inspecting) return null;
          const a = byId.get(e.source),
            b = byId.get(e.target);
          return a && b ? (
            <line
              key={a.n.id + b.n.id}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              strokeOpacity={0.25}
            />
          ) : null;
        })}
      </svg>
      <div ref={cardList}>
        {p.notes.map((n, i) => {
          const center = byId.get(n.id);
          const cluster = p.clusters.find((c) => c.id === n.clusterId);
          return (
            <button
              key={n.id}
              data-note-id={n.id}
              className={"glassnote" + (p.selected === n.id ? " selected" : "")}
              onClick={() => p.pick(n)}
              onPointerEnter={() => setHover(n.id)}
              onPointerLeave={() => setHover("")}
              onFocus={() => setHover(n.id)}
              onBlur={() => setHover("")}
              title={previews[i]}
              style={
                {
                  left: center?.x,
                  top: center?.y,
                  transform: `translate(-50%, -50%) scale(${scale / fullScale})`,
                  "--tone": cluster?.color || "#c7ccde",
                } as React.CSSProperties
              }
            >
              <span className="cardmark" aria-hidden="true">
                {n.isTask ? (n.isCompleted ? "☑" : "□") : "•"}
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
  const targetView = () =>
    p.overview
      ? { x: 3, y: 2.5, z: home.z, zoom: 0.135 }
      : { ...home, zoom: p.zoom };
  const initial = useMemo(targetView, [p.date, p.zoom, p.overview]);
  const [camera, setCamera] = useState<Camera>(initial),
    live = useRef(initial),
    animation = useRef(0);
  const flight = useRef<{
    start: number;
    end: number;
    anchors: Map<number, { x: number; y: number }>;
  } | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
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
    if (
      Math.abs(live.current.x - center.x) > 0.01 ||
      Math.abs(live.current.y - center.y) > 0.01 ||
      Math.abs(live.current.z - center.z) > 0.01
    )
      return;
    cancelAnimationFrame(animation.current);
    move({
      ...live.current,
      x: center.x + (card.offsetLeft / size.w - 0.5) * 0.55,
      y: center.y + (card.offsetTop / size.h - 0.5) * 0.55,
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
      const notes = notesByDate.get(date) ?? emptyDay.nodes;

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
