import type { Point } from "./engine/types.ts";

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
