import { excerpt } from "./storage";
import {
  createCurrent,
  createStars,
  advanceStar,
  animateStars,
  wrap,
} from "./stars";
import { useEffect, useRef, useMemo, useState } from "react";
import ForceGraph from "react-force-graph-3d";
import { cardBounds, cardSize } from "./cards";
import * as THREE from "three";
import type { MapProps } from "./Map";
import type { SemanticEdge } from "./engine/semanticEngine";
export default function Space3D(p: MapProps) {
  const box = useRef<HTMLDivElement>(null),
    ref = useRef<any>(null),
    labels = useRef(new Map<string, HTMLButtonElement>()),
    [size, setSize] = useState([600, 500]),
    [hover, setHover] = useState("");
  useEffect(() => {
    const o = new ResizeObserver(([e]) =>
      setSize([e.contentRect.width, e.contentRect.height]),
    );
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const data = useMemo(
    () => ({
      nodes: p.nodes.map((n) => ({
        ...n,
        ...n.position,
        fx: n.position!.x,
        fy: n.position!.y,
        fz: n.position!.z,
      })),
      links: p.edges.map((e) => ({ ...e })),
    }),
    [p.nodes, p.edges],
  );
  useEffect(() => {
    const b = cardBounds(p.nodes),
      distance =
        (Math.max(b.height, (b.width * size[1]) / size[0]) * 1.3) / p.zoom;
    ref.current?.cameraPosition(
      { x: b.x, y: b.y, z: distance },
      { x: b.x, y: b.y, z: 0 },
      0,
    );
  }, [p.zoom, p.reset, p.nodes, size]);
  useEffect(() => {
    const n = p.nodes.find((n) => n.id === p.focus?.id)?.position;
    if (!n || !ref.current) return;
    const graph = ref.current;
    const from = graph.camera().position.clone();
    const originalTarget = graph.controls().target.clone();
    const target = new THREE.Vector3(n.x, n.y, n.z);
    const end = target.clone().add(new THREE.Vector3(0, 0, 265));
    const start = performance.now();
    let frame = 0;
    function move(now: number) {
      const t = Math.min(1, (now - start) / 450);
      const eased = 1 - (1 - t) ** 3;
      graph.cameraPosition(
        from.clone().lerp(end, eased),
        originalTarget.clone().lerp(target, eased),
        0,
      );
      if (t < 1) frame = requestAnimationFrame(move);
    }
    frame = requestAnimationFrame(move);
    return () => cancelAnimationFrame(frame);
  }, [p.focus]);
  useEffect(() => {
    const scene = ref.current?.scene();
    if (!scene) return;
    const group = new THREE.Group();
    if (p.grid) {
      const g = new THREE.GridHelper(2200, 70, 0x343646, 0x252631);
      g.position.y = -180;
      group.add(g);
    }
    let stop: (() => void) | undefined;
    if (p.stars) {
      const stars = createStars(225),
        positions = new Float32Array(stars.length * 3);
      const geometry = new THREE.BufferGeometry(),
        attribute = new THREE.BufferAttribute(positions, 3).setUsage(
          THREE.DynamicDrawUsage,
        );
      geometry.setAttribute("position", attribute);
      const cloud = new THREE.Points(
        geometry,
        new THREE.PointsMaterial({ color: 0xe5e7ed, size: 0.8 }),
      );
      cloud.frustumCulled = false;
      group.add(cloud);
      const current = createCurrent();
      stop = animateStars((time, dt) => {
        const flow = current(time, dt);
        stars.forEach((star, i) => {
          advanceStar(star, flow, dt, 1800, 1800);
          attribute.setXYZ(
            i,
            wrap(star.x * 1800 + star.dx, 1800) - 900,
            wrap(star.y * 1800 + star.dy, 1800) - 900,
            star.z * 1800 - 900,
          );
        });
        attribute.needsUpdate = true;
      });
    }
    scene.add(group);
    return () => {
      stop?.();
      scene.remove(group);
      group.traverse((obj: any) => {
        obj.geometry?.dispose();
        obj.material?.map?.dispose();
        obj.material?.dispose();
      });
    };
  }, [p.grid, p.stars]);
  // DOM labels let the compositor blur the rendered WebGL scene, including
  // moving particles. The transparent sprites provide matching hit targets.
  useEffect(() => {
    let frame = 0;
    const vector = new THREE.Vector3(),
      previous = new THREE.Matrix4(),
      matrix = new THREE.Matrix4();
    function project() {
      frame = requestAnimationFrame(project);
      const camera = ref.current?.camera();
      if (!camera) return;
      matrix.multiplyMatrices(
        camera.projectionMatrix,
        camera.matrixWorldInverse,
      );
      if (matrix.equals(previous)) return;
      previous.copy(matrix);
      for (const n of p.nodes) {
        const el = labels.current.get(n.id);
        if (!el || !n.position) continue;
        vector
          .set(n.position.x, n.position.y, n.position.z)
          .applyMatrix4(camera.matrixWorldInverse);
        const depth = -vector.z;
        vector.applyMatrix4(camera.projectionMatrix);
        el.hidden = depth <= 0 || Math.abs(vector.z) > 1;
        if (el.hidden) {
          el.style.visibility = "hidden";
          continue;
        }
        el.style.visibility = "visible";
        const side =
          (cardSize * size[1] * camera.projectionMatrix.elements[5]) /
          (2 * depth);
        const x = ((1 + vector.x) * size[0]) / 2 - side / 2,
          y = ((1 - vector.y) * size[1]) / 2 - side / 2;
        el.style.transform =
          "translate(" + x + "px," + y + "px) scale(" + side / 136 + ")";
        el.style.zIndex = String(Math.round((1 - vector.z) * 100000));
      }
    }
    project();
    return () => cancelAnimationFrame(frame);
  }, [p.nodes, size]);
  return (
    <div className="threebox" ref={box}>
      <ForceGraph
        ref={ref}
        width={size[0]}
        height={size[1]}
        graphData={data}
        cooldownTicks={0}
        backgroundColor="#010102"
        showNavInfo={false}
        nodeThreeObject={(n) => {
          const sprite = new THREE.Sprite(
            new THREE.SpriteMaterial({
              transparent: true,
              opacity: 0,
              depthWrite: false,
            }),
          );
          sprite.scale.setScalar(cardSize);
          return sprite;
        }}

        linkVisibility={(link) =>
          [link.source, link.target].some((endpoint) => {
            const id =
              typeof endpoint === "object" && endpoint
                ? (endpoint as { id: string }).id
                : endpoint;
            return id === (hover || p.selected);
          })
        }
        linkColor={() => "#aeb0c2"}
        linkWidth={(link) =>
          0.6 + ((link as Partial<SemanticEdge>).similarity ?? 0.3) * 1.4
        }
        linkOpacity={0.28}
        onNodeClick={(n) => p.pick(n)}
      />
      <div className="spatial-labels">
        {p.nodes.map((n) => (
          <button
            key={n.id}
            ref={(el) => {
              if (el) labels.current.set(n.id, el);
              else labels.current.delete(n.id);
            }}
            onPointerEnter={() => setHover(n.id)}
            onPointerLeave={() => setHover("")}
            onFocus={() => setHover(n.id)}
            onBlur={() => setHover("")}
            aria-label={excerpt(n.text)}
            className={
              "glassnote" +
              (p.selected === n.id || hover === n.id ? " selected" : "")
            }
            style={
              {
                "--tone":
                  p.clusters.find((c) => c.id === n.clusterId)?.color ||
                  "#c7ccde",
              } as React.CSSProperties
            }
            onClick={() => p.pick(n)}
          >
            <span className="cardmark" aria-hidden="true">
              {n.isTask ? (n.isCompleted ? "☑" : "□") : "•"}
            </span>
            <span className={"cardtext" + (n.isCompleted ? " struck" : "")}>
              {excerpt(n.text)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
