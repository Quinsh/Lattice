import type { AtomicNote } from "./engine/semanticEngine";

export const cardSize = 68;
// Keep each note near its engine coordinate while leaving room for its text.
export function spaceCards(notes: AtomicNote[]) {
  const placed: AtomicNote[] = [];
  for (const note of notes) {
    const origin = note.position!;
    let x = origin.x,
      y = origin.y;
    for (
      let i = 1;
      placed.some(
        (other) =>
          Math.abs(other.position!.x - x) < cardSize + 12 &&
          Math.abs(other.position!.y - y) < cardSize + 12,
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
export function cardBounds(nodes: AtomicNote[]) {
  const xs = nodes.map((n) => n.position!.x),
    ys = nodes.map((n) => n.position!.y);
  const left = nodes.length ? Math.min(...xs) : 0,
    right = nodes.length ? Math.max(...xs) : 0;
  const bottom = nodes.length ? Math.min(...ys) : 0,
    top = nodes.length ? Math.max(...ys) : 0;
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    width: right - left + cardSize + 74,
    height: top - bottom + cardSize + 74,
  };
}
