const scene = document.querySelector<HTMLElement>(".constellation")!;

// A missing or slow observer must never freeze the scene at its first frame.
// Only pause after we actually know the notes have scrolled out of view.
if (typeof IntersectionObserver === "function" && CSS.supports("width", "1cqw")) {
  let inView = true;
  function sync() {
    scene.toggleAttribute("data-paused", !inView || document.hidden);
  }
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    sync();
  }).observe(scene);
  document.addEventListener("visibilitychange", sync);
  sync();
  scene.setAttribute("data-motion", "");
}
