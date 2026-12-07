import { spaceCards } from "./cards";
import CalendarMap from "./CalendarMap";
import { useMemo, lazy, Suspense } from "react";
import {
  type TopicCluster,
  type AtomicNote,
  type SemanticEdge,
} from "./engine/semanticEngine";
export type MapProps = {
  clusters: TopicCluster[];
  nodes: AtomicNote[];
  edges: SemanticEdge[];
  selected: string;
  focus: { id: string; seq: number } | null;
  grid: boolean;
  stars: boolean;
  zoom: number;
  reset: number;
  pick: (n: AtomicNote) => void;
};
export const Space3D = lazy(() => import("./Space3D"));
export function Graph(
  p: MapProps & {
    mode: string;
    date: string;
    overview: boolean;
    visit: (date: string) => void;
  },
) {
  const nodes = useMemo(
    () => (p.mode === "3D" ? spaceCards(p.nodes) : p.nodes),
    [p.nodes, p.mode],
  );
  return p.mode === "3D" ? (
    <Suspense fallback={<small>Loading space…</small>}>
      <Space3D {...p} nodes={nodes} />
    </Suspense>
  ) : (
    <CalendarMap {...p} />
  );
}
