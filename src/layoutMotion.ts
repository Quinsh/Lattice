import type { PhysicsCardNode } from "./engine/physics2d";

// Gravity determines where the cards belong. The display clock only determines
// the journey there. Pin and drag gestures read the live, interpolated position.
export function layoutMotion(
  start: PhysicsCardNode[],
  target: PhysicsCardNode[],
  draw: (cards: PhysicsCardNode[]) => void,
  finish: () => void,
) {
  const moving: { card: PhysicsCardNode; x: number; y: number; dx: number; dy: number }[] = [];
  let longest = 0;
  const cards = target.map((node, i) => {
    const { x, y } = start[i];
    const dx = node.x - x, dy = node.y - y;
    if (!dx && !dy) return node;
    const card = { ...node, vx: 0, vy: 0 };
    moving.push({ card, x, y, dx, dy });
    longest = Math.max(longest, Math.hypot(dx, dy));
    return card;
  });
  if (longest < .25) return;
  const duration = Math.min(480, 210 + 10 * Math.sqrt(longest));
  let elapsed = 0;
  let frame = 0;
  return {
    play() {
      // Escape during a drag restores the very frame we paused on.
      const origin = performance.now() - elapsed;
      function step(now: number) {
        elapsed = Math.max(elapsed, now - origin);
        if (elapsed >= duration) return finish();
        const t = elapsed / duration;
        const eased = t * t * (3 - 2 * t);
        for (const { card, x, y, dx, dy } of moving) {
          card.x = x + dx * eased;
          card.y = y + dy * eased;
        }
        draw(cards);
        frame = requestAnimationFrame(step);
      }
      frame = requestAnimationFrame(step);
    },
    pause() {
      cancelAnimationFrame(frame);
    },
  };
}
