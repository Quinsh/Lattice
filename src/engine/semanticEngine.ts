export type Point = { x: number; y: number; z: number };
export interface AtomicNote {
  id: string;
  text: string;
  previewText?: string;
  markdown?: string;
  date: string;
  isTask: boolean;
  isCompleted: boolean;
  clusterId?: string;
  position?: Point;
}
export interface SemanticEdge {
  source: string;
  target: string;
  similarity: number;
}
export interface TopicCluster {
  id: string;
  label: string;
  color: string;
  centroid: Point;
}
export interface SemanticEngine {
  processNotes(notes: AtomicNote[]): Promise<{
    nodes: AtomicNote[];
    edges: SemanticEdge[];
    clusters: TopicCluster[];
  }>;
  onNoteAdded(
    note: AtomicNote,
    existingNotes: AtomicNote[],
  ): Promise<{ node: AtomicNote; newEdges: SemanticEdge[] }>;
}
export const clusters: TopicCluster[] = [
  ["research", "Research ideas", "#b391fc", -105, 86],
  ["engineering", "Engineering", "#77b8f7", 115, 37],
  ["daily", "Daily tasks", "#e6b573", -123, -88],
  ["personal", "Personal", "#79c6ac", 93, -124],
].map(([id, label, color, x, y]) => ({
  id: String(id),
  label: String(label),
  color: String(color),
  centroid: { x: Number(x), y: Number(y), z: 0 },
}));
export const samples = [
  [
    "Explore spatial memory",
    "Notes as constellations",
    "Associative thinking",
    "Read about cognitive maps",
    "Sketch a research question",
    "Collect interface references",
    "Revisit the garden metaphor",
    "Patterns in daily writing",
    "Memory and place",
  ],
  [
    "Prototype the map view",
    "Tune node rendering",
    "Local-first architecture",
    "Review the sync flow",
    "Test the save shortcut",
    "Trace render latency",
    "Simplify the parser",
    "Document the data model",
    "Try an orthographic camera",
  ],
  [
    "Plan the week",
    "Send design feedback",
    "Review project notes",
    "Clear the inbox",
    "Book the train tickets",
    "Schedule a team check-in",
    "Pick up coffee beans",
    "Update the roadmap",
    "Organize the desk",
  ],
  [
    "Walk without headphones",
    "Evening reading ritual",
    "Take the long way home",
    "Keep a small sketchbook",
    "Listen to the rain",
    "Make time for drawing",
    "Call an old friend",
    "A quieter morning",
    "Photograph the evening light",
  ],
];
const offsets = [
  [-47, 3],
  [-13, 31],
  [26, 11],
  [55, -8],
  [9, -27],
  [-29, -24],
  [-64, -9],
  [41, 38],
  [-8, 3],
];
const hash = (s: string) =>
  Array.from(s).reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0, 7);
function place(n: AtomicNote) {
  let c = samples.findIndex((a) => a.includes(n.text)),
    i = c < 0 ? hash(n.id) : samples[c].indexOf(n.text);
  if (c < 0) c = n.isTask ? 2 : hash(n.text) % 4;
  const t = clusters[c],
    o = offsets[i % 9],
    angle = [0, -0.45, 0.22, 0.7][c];
  return {
    ...n,
    clusterId: t.id,
    position: {
      x:
        t.centroid.x +
        o[0] * Math.cos(angle) -
        o[1] * Math.sin(angle) +
        (i > 8 ? i % 23 : 0),
      y:
        t.centroid.y +
        o[0] * Math.sin(angle) +
        o[1] * Math.cos(angle) +
        (i > 8 ? i % 19 : 0),
      z: ((i % 7) - 3) * 6,
    },
  };
}
export class MockSemanticEngine implements SemanticEngine {
  async processNotes(notes: AtomicNote[]) {
    const nodes = notes.map(place),
      edges: SemanticEdge[] = [];
    for (const c of clusters) {
      const group = nodes.filter((n) => n.clusterId === c.id);
      group.forEach((n, i) => {
        for (const j of [i - 1, i - 3])
          if (j >= 0)
            edges.push({ source: n.id, target: group[j].id, similarity: 0.78 });
      });
    }
    const heads = clusters
      .map((c) => nodes.find((n) => n.clusterId === c.id))
      .filter((n) => !!n);
    heads
      .slice(1)
      .forEach((n, i) =>
        edges.push({ source: n.id, target: heads[i].id, similarity: 0.22 }),
      );
    return { nodes, edges, clusters };
  }
  async onNoteAdded(note: AtomicNote, existingNotes: AtomicNote[]) {
    const graph = await this.processNotes([...existingNotes, note]);
    return {
      node: graph.nodes.at(-1)!,
      newEdges: graph.edges.filter(
        (e) => e.source === note.id || e.target === note.id,
      ),
    };
  }
}
