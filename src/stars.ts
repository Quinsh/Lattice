// Seeded samples keep the same sky and continuous current across frames.
function sample(index: number, channel: number) {
  let n = Math.imul(index + 1, 0x85ebca6b) ^ Math.imul(channel + 1, 0xc2b2ae35);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
}
export function createStars(count: number) {
  return Array.from({ length: count }, (_, id) => ({
    id,
    x: sample(id, 0),
    y: sample(id, 1),
    z: sample(id, 2),
    dx: 0,
    dy: 0,
    depth: sample(id, 3),
    heading: sample(id, 5) * Math.PI * 2,
    cruise: 0.4 + 6.8 * sample(id, 6) ** 2,
    turnSeconds: 3 + 9 * sample(id, 7),
    paceSeconds: 2 + 6 * sample(id, 8),
    offset: 100 * sample(id, 9),
    susceptibility: sample(id, 10) ** 2,
  }));
}
export type Star = ReturnType<typeof createStars>[number];
const turn = 2 * Math.PI;

function smoothSample(channel: number, position: number) {
  const segment = Math.floor(position),
    f = position - segment;
  const blend = f * f * (3 - 2 * f);
  return (
    sample(segment, channel) * (1 - blend) +
    sample(segment + 1, channel) * blend
  );
}

// Integrate the wave's phase so a change of speed never jumps the crest.
export function createCurrent() {
  let phase = 0;
  return (time: number, dt: number) => {
    phase += dt * (0.23 + 0.36 * smoothSample(41, time / 9));
    return { phase, strength: 0.4 + 0.65 * smoothSample(42, time / 7), time };
  };
}

export function advanceStar(
  star: Star,
  current: { phase: number; strength: number; time: number },
  dt: number,
  width: number,
  height: number,
) {
  // Sample at the particle's current position. Whole spatial cycles allow
  // stars crossing a wrapped edge to enter the same current on the other side.
  const x = turn * (star.x + star.dx / width),
    y = turn * (star.y + star.dy / height);
  const crest = x - current.phase + 0.48 * Math.sin(y + 0.32 * current.phase);
  const age = current.time + star.offset;
  const heading =
    star.heading +
    3.6 * (smoothSample(star.id + 101, age / star.turnSeconds) - 0.5);
  const pace =
    star.cruise *
    (0.35 + 1.3 * smoothSample(star.id + 1103, age / star.paceSeconds));
  // A passing crest nudges only the particles within its narrow band.
  const pulse = Math.max(0, Math.cos(crest)) ** 6;
  const nudge = pulse * current.strength * star.susceptibility;
  star.dx += dt * (pace * Math.cos(heading) + nudge * Math.cos(y));
  star.dy += dt * (pace * Math.sin(heading) + nudge * Math.sin(y));
}
export function animateStars(draw: (time: number, dt: number) => void) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0,
    last = 0,
    time = 0;
  function tick(now: number) {
    if (!last) last = now;
    if (now - last >= 1000 / 30) {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      time += dt;
      draw(time, dt);
    }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    last = 0;
    draw(time, 0);
    if (!document.hidden && !reduced.matches)
      frame = requestAnimationFrame(tick);
  }
  sync();
  reduced.addEventListener("change", sync);
  document.addEventListener("visibilitychange", sync);
  return () => {
    cancelAnimationFrame(frame);
    reduced.removeEventListener("change", sync);
    document.removeEventListener("visibilitychange", sync);
  };
}
export const wrap = (value: number, span: number) =>
  ((value % span) + span) % span;
