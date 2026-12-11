import type { AtomicNote } from "./engine/semanticEngine";
import { calendarPreview } from "./calendarPreview.ts";

export const cardSize = 68;
type SizedNote = AtomicNote & { width?: number; height?: number };

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Estimates engine-unit card dimensions from note text before DOM measurement,
 * matching `.calendar-map .glassnote` preview wrapping scaled by `1 / 2`.
 */
export function estimateCardDimensions(text: string): {
  width: number;
  height: number;
} {
  const preview = calendarPreview(text);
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

// Keep each note near its engine coordinate while leaving room for its text.
export function spaceCards<T extends SizedNote>(notes: T[]) {
  const placed: T[] = [];
  for (const note of notes) {
    const origin = note.position!;
    let x = origin.x,
      y = origin.y;
    for (
      let i = 1;
      placed.some(
        (other) =>
          Math.abs(other.position!.x - x) <
            ((other.width ?? cardSize) + (note.width ?? cardSize)) / 2 + 12 &&
          Math.abs(other.position!.y - y) <
            ((other.height ?? cardSize) + (note.height ?? cardSize)) / 2 + 12,
      );
      i++
    ) {
      const radius = 12 * Math.sqrt(i),
        angle = i * 2.399963;
      x = origin.x + radius * Math.cos(angle);
      y = origin.y + radius * Math.sin(angle);
    }
    placed.push({ ...note, position: { x, y, z: origin.z } });
  }
  return placed;
}
export function cardBounds(nodes: SizedNote[]) {
  if (!nodes.length)
    return { x: 0, y: 0, width: cardSize + 74, height: cardSize + 74 };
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
    width: right - left + 74,
    height: top - bottom + 74,
  };
}
