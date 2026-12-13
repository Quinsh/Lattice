import type { NoteLayoutRecord, PhysicsSpacingSettings, WorkspaceLayoutFile } from "./engine/types.ts";
import { pinNotesBatch } from "./layoutStore.ts";

export type PlacementUndo = {
  pins: { id: string; date: string; x: number; y: number }[];
  applied: NoteLayoutRecord[];
  distance?: { from: number; to: number; resetFloating?: number };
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
  return { pins, applied, distance: continuous && previous.distance && distance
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
