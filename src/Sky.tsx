import { useEffect, useMemo, useRef, useState } from "react";
import { createStars, advanceStar, animateStars, createCurrent, wrap } from "./stars";
import type { Size } from "./camera";
import type { Point } from "./engine/types";

// Reuse the same positions and phase when a window or reader covers the map.
function createSky(w: number, h: number) {
  const stars = createStars(Math.ceil((w * h) / 9200));
  const current = createCurrent();
  let time = 0;
  return (ctx: CanvasRenderingContext2D, pan: Point, dt: number) => {
    time += dt;
    const flow = current(time, dt);
    ctx.clearRect(0, 0, w, h);
    for (const star of stars) {
      advanceStar(star, flow, dt, w, h);
      const parallax = 0.12 + 0.22 * star.depth;
      const x = wrap(w * star.x + star.dx + pan.x * parallax, w);
      const y = wrap(h * star.y + star.dy + pan.y * parallax, h);
      ctx.fillStyle = `rgba(235,237,244,${0.18 + 0.53 * star.depth})`;
      ctx.beginPath();
      ctx.arc(x, y, 0.45 + 0.6 * star.depth, 0, Math.PI * 2);
      ctx.fill();
    }
  };
}

export default function Sky({ size: {w, h}, pan, covered }: { size: Size; pan: Point; covered: boolean }) {
  const dust = useRef<HTMLCanvasElement>(null);
  const panRef = useRef(pan);
  panRef.current = pan;
  const draw = useMemo(() => createSky(w, h), [w, h]);
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const focus = () => setFocused(true), blur = () => setFocused(false);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    };
  }, []);
  useEffect(() => {
    const canvas = dust.current!, ctx = canvas.getContext("2d");
    if (!ctx || !w || !h) return;
    const d = devicePixelRatio;
    const width = Math.round(w * d), height = Math.round(h * d);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    if (covered || !focused) return draw(ctx, panRef.current, 0);
    return animateStars((_, dt) => draw(ctx, panRef.current, dt));
  }, [w, h, draw, covered, focused]);
  return <canvas ref={dust} aria-hidden="true" />;
}
