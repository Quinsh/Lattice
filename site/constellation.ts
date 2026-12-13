const scene = document.querySelector<HTMLElement>(".constellation")!;

// Keep the note reveals and their threads on the same clock when a visitor
// scrolls past the scene, switches tabs, or opens the site in the background.
let inView = false;
function sync() {
  scene.toggleAttribute("data-paused", !inView || document.hidden);
}

sync();
new IntersectionObserver(([entry]) => {
  inView = entry.isIntersecting;
  sync();
}).observe(scene);
document.addEventListener("visibilitychange", sync);
