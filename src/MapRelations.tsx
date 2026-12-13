import { memo, useMemo } from "react";
import type { AtomicNote, Point, SemanticEdge, TopicCluster } from "./engine/types";
import { fullScale } from "./camera";
import { cardSize } from "./cards";

type Centers = ReadonlyMap<string, Point & { n: AtomicNote }>;

export const RegionGlows = memo(function RegionGlows({
  byId, clusters,
}: { byId: Centers; clusters: TopicCluster[] }) {
  const groups = new Map<string, { x: number; y: number; length: number }>();
  for (const { n, x, y } of byId.values()) {
    if (!n.clusterId) continue;
    const sum = groups.get(n.clusterId) ?? { x: 0, y: 0, length: 0 };
    sum.x += x;
    sum.y += y;
    sum.length++;
    groups.set(n.clusterId, sum);
  }
  return clusters.map(c => {
    const group = groups.get(c.id);
    if (!group || group.length < 2) return null;
    return (
      <div key={c.id} aria-hidden="true" className="region-glow" style={{
        left: group.x / group.length,
        top: group.y / group.length,
        width: Math.min(460, cardSize * fullScale * (2.6 + Math.sqrt(group.length) * 0.55)),
        background: "radial-gradient(circle," + c.color + "11,transparent 70%)",
      }} />
    );
  });
});

type ThreadProps = {
  edges: SemanticEdge[];
  kingEdges: SemanticEdge[];
  byId: Centers;
  inspecting: string;
  settling: Set<string>;
  moving?: Point & { id: string };
};

// Hover and a direct drag change just the visible threads. Avoid producing a
// new list of thousands of card buttons when only one endpoint has moved.
export const Threads = memo(function Threads({
  edges, kingEdges, byId, inspecting, settling, moving,
}: ThreadProps) {
  const visible = useMemo(() => {
    const links: SemanticEdge[] = [], inferred: SemanticEdge[] = [];
    if (!inspecting && !settling.size) return { links, inferred };
    const pairs = new Set(kingEdges.flatMap(e => [e.source + ":" + e.target, e.target + ":" + e.source]));
    for (const edge of edges) {
      const { source, target } = edge;
      if (source !== inspecting && target !== inspecting && !settling.has(source) && !settling.has(target)) continue;
      if (pairs.has(source + ":" + target)) continue;
      (edge.evidence?.kind === "wikilink" ? links : inferred).push(edge);
    }
    return { links, inferred };
  }, [edges, kingEdges, inspecting, settling]);
  function line(edge: SemanticEdge, king: boolean) {
    const a = moving?.id === edge.source ? moving : byId.get(edge.source);
    const b = moving?.id === edge.target ? moving : byId.get(edge.target);
    if (!a || !b) return null;
    return (
      <line
        key={(king ? "king::" : "") + edge.source + "::" + edge.target}
        className={king ? "king-thread" : undefined}
        x1={a.x} y1={a.y} x2={b.x} y2={b.y}
        strokeDasharray={king ? "5 3" : edge.evidence?.kind === "embedding" ? "4 3" : "2 3"}
        strokeOpacity={king ? Math.min(0.85, 0.35 + edge.similarity * 0.5) : Math.min(0.75, 0.2 + edge.similarity * 0.5)}
      />
    );
  }
  const inferred = visible.inferred.map(edge => line(edge, false)).filter(Boolean);
  // At fit scale dozens of overlaid strokes can obscure the card. Fade
  // their composite, keeping explicit links and pin placement at full contrast.
  const intensity = inferred.length > 12 ? Math.max(.4, Math.sqrt(12 / inferred.length)) : 1;
  return (
    <>
      {kingEdges.map(edge => line(edge, true))}
      <g className="inferred" style={{ "--intensity": intensity } as React.CSSProperties}>
        {inferred}
      </g>
      {visible.links.map(edge => line(edge, false))}
    </>
  );
});
