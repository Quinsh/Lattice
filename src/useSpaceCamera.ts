import { useCallback, useLayoutEffect, useRef, useState, type RefObject, type SetStateAction } from "react";
import { bookmark, savedCamera, type Camera, type Size } from "./camera";
import type { Point } from "./engine/types";

// The camera is a local viewing preference. Keep it out of portable pin
// metadata and never persist the temporary camera used by search.
export function useSpaceCamera(
  cameraId: string, reset: number, size: Size, positions: RefObject<Map<string, Point>>,
) {
  const key = "lattice-camera:v1:" + cameraId;
  const [manual, setManual] = useState<Camera | null>(null);
  const first = useRef(true);
  const pending = useRef(false);
  const timer = useRef(0);

  function restore() {
    if (!first.current || !positions.current.size) return;
    first.current = false;
    try {
      const camera = savedCamera(localStorage.getItem(key), positions.current, size);
      if (camera) setManual(camera);
    } catch { /* Fit the map if preferences are unavailable. */ }
  }

  const change = useCallback((value: SetStateAction<Camera | null>) => {
    first.current = false;
    pending.current = true;
    setManual(value);
  }, []);

  useLayoutEffect(() => {
    if (reset > 0) change(null);
  }, [reset, change]);

  const flush = useCallback(() => {
    if (!pending.current) return;
    pending.current = false;
    clearTimeout(timer.current);
    try {
      const raw = manual && bookmark(manual, positions.current, size);
      if (raw) localStorage.setItem(key, raw);
      else localStorage.removeItem(key);
    } catch { /* Storage pressure must not prevent panning or fitting. */ }
  }, [key, manual, positions, size]);

  const last = useRef(flush);
  useLayoutEffect(() => {
    last.current = flush;
    if (!pending.current) return;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 200);
  }, [flush, reset]);

  useLayoutEffect(() => {
    const save = () => last.current();
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", save);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", save);
      save();
    };
  }, []);

  return { manual, setManual: change, restore, flush };
}
