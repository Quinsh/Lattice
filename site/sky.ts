import { advanceStar, animateStars, createCurrent, createStars, wrap } from "../src/stars";

const sky = document.querySelector<HTMLCanvasElement>("#stars")!;
const context = sky.getContext("2d");
if (context) {
  let width = 0, height = 0;
  let stars = createStars(0);
  const current = createCurrent();
  function render(time: number, dt: number) {
    context!.clearRect(0, 0, width, height);
    const flow = current(time, dt);
    for (const star of stars) {
      advanceStar(star, flow, dt, width, height);
      context!.fillStyle = `rgba(239,240,248,${0.18 + star.depth * 0.5})`;
      context!.beginPath();
      context!.arc(wrap(star.x * width + star.dx, width), wrap(star.y * height + star.dy, height), 0.4 + star.depth * 0.65, 0, 2 * Math.PI);
      context!.fill();
    }
  }
  function resize() {
    width = sky.clientWidth;
    height = sky.clientHeight;
    const dpr = Math.min(devicePixelRatio, 2);
    sky.width = Math.round(width * dpr);
    sky.height = Math.round(height * dpr);
    context!.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars = createStars(Math.ceil(width * height / 9200));
    render(0, 0);
  }
  resize();
  if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(sky);
  else window.addEventListener("resize", resize);
  animateStars(render);
}
