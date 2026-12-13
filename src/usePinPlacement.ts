import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AtomicNote, AutoPlaceRequest, PhysicsSpacingSettings, Point } from "./engine/types";
import { pinNotesBatch } from "./layoutStore";
import { placementCurrent, rememberPlacement, undoPlacement, undoSpacing, type PlacementUndo } from "./placementUndo";
import type { MapControls } from "./SpaceMap";
import { message, type SpaceSession } from "./spaceSession";
import type { useSpaceIndex } from "./useSpaceIndex";

const PHYSICS_SETTINGS_KEY = "lattice-physics-settings";

function clampDistance(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.min(2.5, Math.max(0.5, Math.round(value * 20) / 20));
}

function loadPhysicsSettings(key: string): PhysicsSpacingSettings {
  try {
    // Older versions shared one value. Keep it as the initial preference
    // without letting changes in one notebook rearrange every other map.
    const raw = localStorage.getItem(key) ?? localStorage.getItem(PHYSICS_SETTINGS_KEY);
    if (!raw) return { nodeDistance: 1, kingDistance: 1 };
    const parsed = JSON.parse(raw) as Partial<PhysicsSpacingSettings>;
    return {
      nodeDistance: clampDistance(parsed.nodeDistance),
      kingDistance: clampDistance(parsed.kingDistance),
    };
  } catch {
    return { nodeDistance: 1, kingDistance: 1 };
  }
}

type Options = {
  session: SpaceSession;
  index: Pick<ReturnType<typeof useSpaceIndex>, "engine" | "settled">;
  filtered: AtomicNote[];
  mapControls: RefObject<MapControls | null>;
  canPlace: boolean;
  previous?: PlacementUndo;
  report: (result?: { text: string; change?: "Pins"; placement?: PlacementUndo }) => void;
};

// Each mounted Space owns one placement transaction. Requests can be
// superseded while debouncing, waiting on the graph or moving the cards.
// Only the final matching map can commit the pins and their distance.
export function usePinPlacement({ session, index, filtered, mapControls, canPlace, previous, report }: Options) {
  const { layout, active } = session.snapshot();
  const { engine, settled: savePositions } = index;
  const [autoPlacing, setAutoPlacing] = useState(false);
  const [request, setRequest] = useState<AutoPlaceRequest | null>(null);
  const spacingKey = PHYSICS_SETTINGS_KEY + (session.folderIdentity
    ? ":folder:" + session.folderIdentity : ":dir:" + session.dir);
  const [adjustment, setSpacing] = useState<PhysicsSpacingSettings>();
  const [spacingError, setSpacingError] = useState(false);
  const [pendingPlacement, setPendingPlacement] = useState<PlacementUndo>();
  const committedSpacing = useMemo(() => adjustment ?? loadPhysicsSettings(spacingKey), [adjustment, spacingKey]);
  // Show each slider step immediately. Persist its value only with the
  // placement, so an interrupted animation returns to the last real step.
  const spacing = useMemo(() => pendingPlacement?.distance
    ? { ...committedSpacing, kingDistance: pendingPlacement.distance.to }
    : committedSpacing, [pendingPlacement, committedSpacing]);
  const timer = useRef<number>(0);
  const sequence = useRef(0);
  const scoring = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    engine.setSpacing(spacing);
  }, [engine, spacing]);

  useLayoutEffect(() => () => {
    scoring.current?.abort();
    clearTimeout(timer.current);
    sequence.current++;
  }, []);

  const cancelAutoPlace = useCallback((seq?: number) => {
    // The map can finish cancelling a previous animation after a new
    // slider step has already scheduled its own placement.
    if (seq !== undefined && seq !== sequence.current) return;
    sequence.current++;
    scoring.current?.abort();
    clearTimeout(timer.current);
    setRequest(null);
    setPendingPlacement(undefined);
    setAutoPlacing(false);
  }, []);

  const kings = useMemo(() => filtered.filter(n => n.pinned), [filtered]);
  const kingCount = kings.length;

  function beginPlacement(distance?: PlacementUndo["distance"]) {
    return rememberPlacement(layout, layout, kings, pendingPlacement ?? previous, distance, mapControls.current?.capture);
  }

  async function arrange(kingDistance: number) {
    if (!canPlace || session.snapshot().active !== active || kingCount < 2) {
      return cancelAutoPlace();
    }
    const seq = ++sequence.current;
    scoring.current?.abort();
    const controller = scoring.current = new AbortController();
    clearTimeout(timer.current);
    setAutoPlacing(true);
    try {
      const kingEdges = await engine.computeKingEdges(kings, controller.signal);
      if (seq !== sequence.current) return;
      setRequest({ seq, kingIds: kings.map(n => n.id), kingEdges, kingDistance });
    } catch (err) {
      if (seq !== sequence.current) return;
      cancelAutoPlace();
      report({ text: message(err) });
    } finally {
      if (scoring.current === controller) scoring.current = null;
    }
  }

  function place() {
    if (!canPlace || autoPlacing || pendingPlacement) return;
    if (kingCount < 2) return report({ text: "Drag two notes to pin them, then choose Auto place." });
    setPendingPlacement(beginPlacement());
    void arrange(spacing.kingDistance);
  }

  const changeSpacing = useCallback((next: Partial<PhysicsSpacingSettings>) => {
    // A small map with Reduce Motion can settle in a child's layout effect.
    // Its cache signature must already reflect the new spacing at that point.
    const adjusted = { ...committedSpacing, ...next };
    engine.setSpacing(adjusted);
    setSpacing(adjusted);
    try {
      const value = JSON.stringify(adjusted);
      localStorage.setItem(spacingKey, value);
      setSpacingError(localStorage.getItem(spacingKey) !== value);
    } catch {
      setSpacingError(true);
    }
  }, [committedSpacing, engine, spacingKey]);

  function updateNodeDistance(nextValue: number) {
    // A different control interrupts pin placement. Only a new pin step
    // should schedule another movement of manually positioned notes.
    cancelAutoPlace();
    changeSpacing({ nodeDistance: clampDistance(nextValue) });
  }

  function updateKingDistance(nextValue: number) {
    cancelAutoPlace();
    const clamped = clampDistance(nextValue);
    // Scrubbing back before the previous move committed is a cancellation.
    // Re-running Auto place at the same distance would replace manual pins.
    if (clamped === committedSpacing.kingDistance) return;
    if (kingCount >= 2) {
      setPendingPlacement(beginPlacement({ from: spacing.kingDistance, to: clamped }));
      timer.current = window.setTimeout(() => void arrange(clamped), 80);
    } else changeSpacing({ kingDistance: clamped });
  }

  function resetSpacing() {
    cancelAutoPlace();
    // Resetting floating spacing alone is not a request to move pins.
    if (committedSpacing.kingDistance !== 1 && kingCount >= 2 && canPlace) {
      changeSpacing({ nodeDistance: 1 });
      setPendingPlacement(beginPlacement({ from: committedSpacing.kingDistance, to: 1, resetFloating: spacing.nodeDistance }));
      void arrange(1);
    } else changeSpacing({ nodeDistance: 1, kingDistance: 1 });
  }

  const settled = useCallback(
    (
      kingUpdates: Array<{ id: string; date: string; x: number; y: number }>,
      autoPositions: Record<string, Point>,
    ) => {
      const latest = session.snapshot().layout;
      if (pendingPlacement && placementCurrent(latest, pendingPlacement) &&
          kingUpdates.length && kingUpdates.every(u => latest.notes[u.id]?.pinned)) {
        const placed = pinNotesBatch(latest, kingUpdates);
        if (pendingPlacement.distance) changeSpacing({ kingDistance: pendingPlacement.distance.to });
        session.updateLayout(placed);
        savePositions(autoPositions);
        report({
          text: "Pins rearranged", change: "Pins",
          placement: { ...pendingPlacement, applied: kingUpdates.map(({id}) => placed.notes[id]) },
        });
      }
      cancelAutoPlace();
    }, [session, cancelAutoPlace, savePositions, pendingPlacement, changeSpacing, report],
  );

  function undo(change: PlacementUndo) {
    cancelAutoPlace();
    const latest = session.snapshot().layout;
    if (!placementCurrent(latest, change)) return report(undefined);
    const restored = undoPlacement(latest, change);
    const distances = undoSpacing(spacing, change);
    if (distances) changeSpacing(distances);
    if (change.view) mapControls.current?.restore(change.view);
    if (restored !== latest) session.updateLayout(restored);
    report({ text: distances ? "Pins and spacing restored" : "Pin positions restored", change: "Pins" });
  }

  return {
    spacing, spacingError, updateNodeDistance, updateKingDistance, resetSpacing,
    kingCount, request, autoPlacing, pendingPlacement, place, cancelAutoPlace, settled, undo,
  };
}
