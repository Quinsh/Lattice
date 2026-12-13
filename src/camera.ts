import type { CardDimensions, Point } from "./engine/types.ts";

export type Camera = Point & { zoom: number };
export type Size = { w: number; h: number };
export const fullScale = 2;

// The result list covers the right edge of the canvas. Center the card in
// the remaining space, with room for the header, capture bar and focus ring.
export function frameNote(pos: Point, card: Size, size: Size, panelLeft: number): Camera {
  const width = Math.min(size.w, panelLeft);
  const zoom = Math.min(
    1.25,
    Math.max(1, width - 56) / Math.max(1, card.w),
    Math.max(1, size.h - 152) / Math.max(1, card.h),
  );
  return {
    x: pos.x + (size.w - width) / (2 * fullScale * zoom),
    y: pos.y,
    zoom,
  };
}

// Interpolate in screen space so zooming near a distant card does not
// first fling the destination farther away. Pull back for long trips.
export function cameraBetween(from: Camera, to: Camera, progress: number, size: Size): Camera {
  if (progress <= 0) return from;
  if (progress >= 1) return to;
  const t = progress * progress * (3 - 2 * progress);
  const distance = fullScale * Math.hypot(to.x - from.x, to.y - from.y);
  const screens = distance / Math.max(1, Math.min(size.w, size.h));
  const span = (1 - t) / from.zoom + t / to.zoom;
  const extra = Math.max(0, screens - Math.max(1 / from.zoom, 1 / to.zoom));
  const zoom = 1 / (span + 2 * extra * t * (1 - t));
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    zoom,
  };
}

// Pointer offsets are CSS pixels from the viewport center. In world space
// positive Y points up. Accumulate against the previous camera for trackpads
// that deliver several wheel events between animation frames.
export function zoomAt(camera: Camera, dx: number, dy: number, delta: number, fit: number): Camera {
  const zoom = Math.max(Math.min(.02, fit / 2),
    Math.min(5, camera.zoom * Math.exp(-delta * .002)));
  const shift = (1 / camera.zoom - 1 / zoom) / fullScale;
  return { x: camera.x + dx * shift, y: camera.y - dy * shift, zoom };
}

// Hold the focused card's screen position until a growing edge would slip
// under the header or capture bar. Center an oversized card on that axis.
export function zoomAtCard(
  camera: Camera, pos: Point, card: Size, size: Size, delta: number, fit: number,
): Camera {
  const { zoom } = zoomAt(camera, 0, 0, delta, fit);
  const offset = (distance: number, room: number) => {
    const bound = Math.max(0, room);
    const pixels = distance * camera.zoom * fullScale;
    return Math.max(-bound, Math.min(bound, pixels)) / (zoom * fullScale);
  };
  return {
    x: pos.x + offset(camera.x - pos.x, (size.w - card.w * zoom) / 2 - 12),
    y: pos.y + offset(camera.y - pos.y, (size.h - card.h * zoom) / 2 - 76),
    zoom,
  };
}

// A large card can be quite readable with its center offscreen. Use its
// measured rectangle in world units and leave room for the app controls.
export function cardInView(camera: Camera, pos: Point, card: CardDimensions | undefined, size: Size) {
  const scale = camera.zoom * fullScale;
  const top = size.h / 2 + (camera.y - pos.y) * scale;
  const halfHeight = (card?.height ?? 0) * scale / 2;
  return (Math.abs(camera.x - pos.x) - (card?.width ?? 0) / 2) * scale < size.w / 2 - 2 &&
    top + halfHeight > 50 && top - halfHeight < size.h - 66;
}

// Store a manual camera only when there is a card to return to. A deleted
// anchor, a changed layout or a smaller window must never reopen on blank sky.
function inView(camera: Camera, pos: Point, size: Size) {
  return Math.abs(camera.x - pos.x) * fullScale * camera.zoom <= size.w / 2 - 24 &&
    Math.abs(camera.y - pos.y) * fullScale * camera.zoom <= size.h / 2 - 76;
}

// Enter the map at a visible card near the center, even on Macs where Tab
// skips buttons. If the map was panned into empty space, reach the nearest
// card instead. Filtered cards are absent from notes but still have positions.
export function entryCard(
  camera: Camera, size: Size, notes: readonly { id: string }[], positions: ReadonlyMap<string, Point>,
) {
  let distance = Infinity, index: number | undefined, visible = false;
  for (let i = 0; i < notes.length; i++) {
    const pos = positions.get(notes[i].id);
    if (!pos) continue;
    const inside = inView(camera, pos, size);
    const d = (camera.x - pos.x) ** 2 + (camera.y - pos.y) ** 2;
    if ((inside && !visible) || (inside === visible && d < distance)) {
      distance = d;
      visible = inside;
      index = i;
    }
  }
  return index;
}

export function bookmark(camera: Camera, positions: ReadonlyMap<string, Point>, size: Size) {
  let anchor: string | undefined;
  let best = Infinity;
  for (const [id, pos] of positions) {
    if (!inView(camera, pos, size)) continue;
    const distance = (camera.x - pos.x) ** 2 + (camera.y - pos.y) ** 2;
    if (distance < best) {
      best = distance;
      anchor = id;
    }
  }
  return anchor ? JSON.stringify({ anchor, camera }) : null;
}

export function savedCamera(raw: string | null, positions: ReadonlyMap<string, Point>, size: Size): Camera | null {
  if (!raw) return null;
  try {
    const { anchor, camera } = JSON.parse(raw);
    const pos = positions.get(anchor);
    if (!pos || !Number.isFinite(camera?.x) || !Number.isFinite(camera?.y) ||
        !Number.isFinite(camera?.zoom) || camera.zoom <= 0 || camera.zoom > 5 ||
        !inView(camera, pos, size)) return null;
    return { x: camera.x, y: camera.y, zoom: camera.zoom };
  } catch {
    return null;
  }
}

// World Y points up. Prefer the nearest card in the requested direction,
// penalizing sideways distance so a nearly perpendicular neighbor cannot
// take focus ahead of a clearly aligned one.
export function adjacentCard(
  from: string, key: string, notes: readonly { id: string }[], positions: ReadonlyMap<string, Point>,
) {
  const origin = positions.get(from);
  if (!origin) return;
  const horizontal = key === "ArrowLeft" || key === "ArrowRight";
  const sign = key === "ArrowUp" || key === "ArrowRight" ? 1 : -1;
  let best = Infinity, index: number | undefined;
  for (let i = 0; i < notes.length; i++) {
    const pos = positions.get(notes[i].id);
    if (!pos) continue;
    const dx = pos.x - origin.x, dy = pos.y - origin.y;
    const forward = (horizontal ? dx : dy) * sign;
    if (forward <= 0) continue;
    const side = horizontal ? dy : dx;
    const cost = forward + 2 * side ** 2 / forward;
    if (cost < best) {
      best = cost;
      index = i;
    }
  }
  return index;
}
