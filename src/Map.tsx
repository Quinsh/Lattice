import { spaceCards } from "./cards";
import CalendarMap from "./CalendarMap";
import { useMemo, lazy, Suspense } from "react";
import {
  type TopicCluster,
  type AtomicNote,
  type SemanticEdge,
  type AutoPlaceRequest,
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
