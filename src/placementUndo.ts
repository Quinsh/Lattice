import type { AtomicNote, NoteLayoutRecord, PhysicsSpacingSettings, Point, SemanticEdge, WorkspaceLayoutFile } from "./engine/types.ts";
import { pinNotesBatch } from "./layoutStore.ts";

export type SettledMap = {
  notes: readonly AtomicNote[];
  edges: readonly SemanticEdge[];
  positions: ReadonlyMap<string, Point>;
  distance: number;
};

// Only layout edits reuse an indexed graph. Do not replay derived positions
// over a new indexing result, a changed hidden pin or a different spacing.
export function canRestoreMap(view: SettledMap, notes: readonly AtomicNote[],
  edges: readonly SemanticEdge[], distance: number) {
  return view.edges === edges && view.distance === distance && view.notes.length === notes.length &&
    notes.every((n, i) => {
      const before = view.notes[i];
      return !n.embeddingPending && before.id === n.id && view.positions.has(n.id) &&
        !!before.pinned === !!n.pinned && (!n.pinned ||
          (before.position?.x === n.position?.x && before.position?.y === n.position?.y));
    });
}

export type PlacementUndo = {
  pins: { id: string; date: string; x: number; y: number }[];
  applied: NoteLayoutRecord[];
  distance?: { from: number; to: number; resetFloating?: number };
  view?: SettledMap;
};

// A drag, release or archive replaces its immutable record. Do not let an
// earlier Undo take precedence over any of those newer manual decisions.
export function placementCurrent(layout: WorkspaceLayoutFile, undo: PlacementUndo) {
  return undo.applied.every(record => layout.notes[record.id] === record);
}

export function rememberPlacement(
  before: WorkspaceLayoutFile, after: WorkspaceLayoutFile,
  updates: readonly { id: string }[], previous?: PlacementUndo,
  distance?: PlacementUndo["distance"],
  capture?: () => SettledMap | undefined,
): PlacementUndo {
  const applied = updates.map(({id}) => after.notes[id]);
  // A slider can settle several times. Keep the original values across
  // those steps, but don't merge a slider with Reset or Auto place.
  const ids = new Set(updates.map(({id}) => id));
  const continuous = previous && previous.applied.length === applied.length &&
    previous.distance?.to === distance?.from &&
    previous.distance?.resetFloating === undefined && distance?.resetFloating === undefined &&
    previous.applied.every(pin => before.notes[pin.id] === pin && ids.has(pin.id));
  const pins = continuous ? previous.pins : updates.map(({id}) => {
    const note = before.notes[id];
    return { id, date: note.date, x: note.x!, y: note.y! };
  });
  return { pins, applied, view: continuous ? previous.view : capture?.(),
    distance: continuous && previous.distance && distance
    ? { from: previous.distance.from, to: distance.to } : distance };
}

// Preserve unrelated slider changes, including a manual edit after Reset.
export function undoSpacing(current: PhysicsSpacingSettings, { distance }: PlacementUndo) {
  if (!distance || current.kingDistance !== distance.to) return;
  return {
    kingDistance: distance.from,
    nodeDistance: distance.resetFloating !== undefined && current.nodeDistance === 1
      ? distance.resetFloating : current.nodeDistance,
  };
}

export function undoPlacement(layout: WorkspaceLayoutFile, undo: PlacementUndo) {
  if (!placementCurrent(layout, undo)) return layout;
  // Cancelling before the first frame needn't touch the layout file at all.
  if (undo.pins.every(({id, x, y}) => layout.notes[id].x === x && layout.notes[id].y === y)) return layout;
  return pinNotesBatch(layout, undo.pins);
}
