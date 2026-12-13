// CSS transforms are eventually rasterized at single precision. Beyond
// this range adjacent whole plane units cannot be distinguished reliably.
export function usableCoordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 2 ** 24;
}
