import { SpaceSimulation, type PhysicsCardNode, type PhysicsEdge, type PhysicsOptions } from "./physics2d.ts";

// Only card geometry, stable IDs and weights cross this boundary. Resolve
// live pin candidates on the caller's graph before sending a snapshot.
export type LayoutJob = {
  nodes: PhysicsCardNode[];
  edges: PhysicsEdge[];
  options: Omit<PhysicsOptions, "pinCandidates">;
};

self.onmessage = ({ data }: MessageEvent<LayoutJob>) => {
  const sim = new SpaceSimulation(data.nodes, data.edges, data.options);
  self.postMessage(sim.settleAll());
};
