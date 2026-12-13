import type { AtomicNote } from "./engine/types";
import { cardPreview } from "./cardPreview.ts";

// The first marker is omitted from document titles and indexed text. On a
// checklist card it belongs beside its item, just like the remaining markers.
export function cardText(note: AtomicNote) {
  const text = note.previewText ?? note.text;
  return note.checklist ? (note.checklist.firstChecked ? "[x] " : "[ ] ") + text : text;
}

export function taskLabel(note: AtomicNote) {
  if (note.checklist) return `${note.checklist.checked} of ${note.checklist.total} tasks complete`;
  return note.isTask ? (note.isCompleted ? "Completed task" : "Task") : "";
}

export const cardSize = 68;
type SizedNote = AtomicNote & { width?: number; height?: number };

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Estimates engine-unit card dimensions from note text before DOM measurement,
 * matching `.space-map .glassnote` preview wrapping scaled by `1 / 2`.
 */
export function estimateCardDimensions(text: string): {
  width: number;
  height: number;
} {
  const preview = cardPreview(text);
  const lines = preview ? preview.split("\n") : [""];
  let maxCols = 0;
  for (const line of lines) {
    let cols = 0;
    for (const _ of graphemes.segment(line)) cols++;
    if (cols > maxCols) maxCols = cols;
  }
  const lineCount = Math.max(1, lines.length);
  const pxWidth = Math.max(56, Math.min(360, maxCols * 7.5 + 32));
  const pxHeight = Math.max(52, Math.min(280, lineCount * 22 + 34));
  return {
    width: pxWidth / 2,
    height: pxHeight / 2,
  };
}

export function cardBounds(nodes: SizedNote[], padding = 74) {
  if (!nodes.length)
    return { x: 0, y: 0, width: cardSize + padding, height: cardSize + padding };
  let left = Infinity,
    right = -Infinity,
    bottom = Infinity,
    top = -Infinity;
  for (const note of nodes) {
    const { x, y } = note.position!;
    const halfWidth = (note.width ?? cardSize) / 2;
    const halfHeight = (note.height ?? cardSize) / 2;
    left = Math.min(left, x - halfWidth);
    right = Math.max(right, x + halfWidth);
    bottom = Math.min(bottom, y - halfHeight);
    top = Math.max(top, y + halfHeight);
  }
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    width: right - left + padding,
    height: top - bottom + padding,
  };
}
