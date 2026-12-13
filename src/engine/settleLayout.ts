import type { LayoutJob } from "./layoutWorker.ts";
import { SpaceSimulation, type PhysicsCardNode } from "./physics2d.ts";

// Subsequent frames of an animation have their own time step. Only instant
// settlement uses this path, and only the final positions are published.
export const BACKGROUND_LAYOUT_SIZE = 300;

export function settleLayout(job: LayoutJob, publish: (nodes: PhysicsCardNode[]) => void) {
  let worker: Worker | undefined;
  let watchdog: number | undefined;
  let channel: MessageChannel | undefined;
  let stopped = false;

  function stopWorker() {
    clearTimeout(watchdog);
    worker?.terminate();
    worker = undefined;
  }
  function cancel() {
    stopped = true;
    stopWorker();
    channel?.port1.close();
    channel?.port2.close();
  }

  // Embedded WebViews may not permit starting another worker. Give input
  // and painting a turn between slices, keeping exactly the same tick order.
  function fallback() {
    if (stopped || channel) return;
    stopWorker();
    const sim = new SpaceSimulation(job.nodes, job.edges, job.options);
    const { port1, port2 } = channel = new MessageChannel();
    port1.onmessage = () => {
      if (stopped) return;
      const end = performance.now() + 8;
      do {
        if (sim.step()) {
          cancel();
          publish(sim.nodes);
          return;
        }
      } while (performance.now() < end);
      port2.postMessage(null);
    };
    port2.postMessage(null);
  }

  try {
    worker = new Worker(new URL("./layoutWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<PhysicsCardNode[]>) => {
      if (stopped || channel) return;
      if (!Array.isArray(data) || data.length !== job.nodes.length || data.some((n, i) =>
        n?.id !== job.nodes[i].id || !Number.isFinite(n.x) || !Number.isFinite(n.y))) {
        fallback();
        return;
      }
      cancel();
      publish(data);
    };
    worker.onerror = e => { e.preventDefault(); fallback(); };
    worker.onmessageerror = fallback;
    watchdog = window.setTimeout(fallback, Math.max(12_000, job.nodes.length * 4));
    worker.postMessage(job);
  } catch {
    fallback();
  }
  return cancel;
}
