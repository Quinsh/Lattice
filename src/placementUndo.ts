import type { NoteLayoutRecord, WorkspaceLayoutFile } from "./engine/types.ts";
import { pinNotesBatch } from "./layoutStore.ts";

export type PlacementUndo = {
  pins: { id: string; date: string; x: number; y: number }[];
  applied: NoteLayoutRecord[];
};

// A drag, release or archive replaces its immutable record. Do not let an
// earlier Undo take precedence over any of those newer manual decisions.
export function placementCurrent(layout: WorkspaceLayoutFile, undo: PlacementUndo) {
  return undo.applied.every(record => layout.notes[record.id] === record);
}

export function rememberPlacement(
  before: WorkspaceLayoutFile, after: WorkspaceLayoutFile,
  updates: readonly { id: string }[], previous?: PlacementUndo,
): PlacementUndo {
  const applied = updates.map(({id}) => after.notes[id]);
  // A single distance slider gesture can settle several times. Preserve
  // the original coordinates until the feedback expires or the set changes.
  const continuous = previous && previous.applied.length === applied.length &&
    previous.applied.every(pin => before.notes[pin.id] === pin && after.notes[pin.id] !== pin);
  const pins = continuous ? previous.pins : updates.map(({id}) => {
    const note = before.notes[id];
    return { id, date: note.date, x: note.x!, y: note.y! };
  });
  return { pins, applied };
}

export function undoPlacement(layout: WorkspaceLayoutFile, undo: PlacementUndo) {
  return placementCurrent(layout, undo) ? pinNotesBatch(layout, undo.pins) : layout;
}
