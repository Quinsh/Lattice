const scene = document.querySelector<HTMLElement>(".constellation")!;
const cards = Array.from(scene.querySelectorAll<HTMLElement>(".note"));
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function typeNote(card: HTMLElement) {
  const label = card.querySelector("span")!;
  const sentence = label.textContent ?? "";
  label.textContent = "";
  card.classList.add("visible", "typing");
  for (const letter of sentence) {
    label.textContent += letter;
    if (!reducedMotion.matches) await pause(letter === " " ? 82 : 49);
  }
  card.classList.remove("typing");
}

async function play() {
  if (!reducedMotion.matches) await pause(650);
  const pair = scene.querySelector<HTMLElement>(".henry-pair")!;
  for (const card of cards) {
    await typeNote(card);
    if (card.classList.contains("piano")) {
      card.classList.add("drifting");
      scene.classList.add("grouped");
      if (!reducedMotion.matches) await pause(1100);
      scene.classList.add("linked");
    }
    if (!reducedMotion.matches) await pause(300);
  }
  pair.classList.add("grouped");
  if (!reducedMotion.matches) await pause(1100);
  pair.classList.add("linked", "drifting");
}

const observer = new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting)) {
    observer.disconnect();
    void play();
  }
});
observer.observe(scene);
