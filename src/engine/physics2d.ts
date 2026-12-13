import type { CardDimensions, PinCandidates, Point } from "./types.ts";

export interface PhysicsCardNode {
  id: string;
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  width: number;
  height: number;
  pinned?: boolean;
  hasSavedPosition?: boolean;
  isNew?: boolean;
  savedX?: number;
  savedY?: number;
}

export interface PhysicsEdge {
  source: string;
  target: string;
  similarity: number;
}

export interface KingAutoPlaceConfig {
  kingIds: Set<string>;
  kingEdges: PhysicsEdge[];
  kingDistanceScale?: number;
}

export interface PhysicsOptions {
  pinCandidates?: PinCandidates;
  /** Already resolved against exactly this graph and its current pins. */
  pinWinners?: PinWinners;
  /** Only this pin moved since the last settlement. All assignments are unchanged. */
  pinOrigin?: Point & { id: string };
  mode?: "instant" | "space";
  gap?: number;
  extraSpace?: number;
  stiffness?: number;
  existingAnchor?: number;
  newAnchor?: number;
  repulsionRange?: number;
  repulsionStrength?: number;
  damping?: number;
  collisionStrength?: number;
  overlapStiffness?: number;
  maxStep?: number;
  minTicks?: number;
  settleSpeed?: number;
  nodeDistanceScale?: number;
  rebalanceSpacing?: boolean;
  activeIds?: Set<string>;
  kingAutoPlace?: KingAutoPlaceConfig;
  maxTicks?: number;
  instant?: boolean;
}

export const SPACE_PHYSICS_DEFAULTS = {
  stiffness: 0.0045,
  damping: 0.944,
  maxStep: 2.3,
  repulsionRange: 168,
  repulsionStrength: 0.14,
  overlapStiffness: 0.0042,
  existingAnchor: 0.00012,
  newAnchor: 0,
  minTicks: 40,
  settleSpeed: 0.012,
  maxTicks: 540,
} as const;

const DEFAULT_GAP = 14;
const DEFAULT_EXTRA_SPACE = 38;
const DEFAULT_STIFFNESS = 0.14;
const DEFAULT_EXISTING_ANCHOR = 0.012;
const DEFAULT_NEW_ANCHOR = 0;
const DEFAULT_REPULSION_RANGE = SPACE_PHYSICS_DEFAULTS.repulsionRange;
const DEFAULT_REPULSION_STRENGTH = 11;
const DEFAULT_DAMPING = 0.72;
const DEFAULT_COLLISION_STRENGTH = 1;
const DEFAULT_MAX_TICKS = 160;
const MAX_STEP = 24;
const NEIGHBOR_ACTIVE_PADDING = 24;

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hashAngle(key: string): number {
  return (hashString(key) / 4294967296) * Math.PI * 2;
}

function hashSign(aId: string, bId: string, axis: "x" | "y"): number {
  const key = aId < bId ? `${aId}:${bId}:${axis}` : `${bId}:${aId}:${axis}`;
  const bit = hashString(key) & 1;
  return bit === 0 ? 1 : -1;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function unitVector(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  aId: string,
  bId: string,
): { dx: number; dy: number; d: number; ux: number; uy: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const d = Math.hypot(dx, dy);
  if (d >= 0.01) {
    return { dx, dy, d, ux: dx / d, uy: dy / d };
  }
  const key = aId < bId ? `${aId}:${bId}` : `${bId}:${aId}`;
  const theta = hashAngle(key);
  const sign = aId < bId ? 1 : -1;
  return {
    dx,
    dy,
    d,
    ux: Math.cos(theta) * sign,
    uy: Math.sin(theta) * sign,
  };
}

function directionalAllowance(
  a: CardDimensions,
  b: CardDimensions,
  ux: number,
  uy: number,
  gap: number,
): number {
  const halfW = (a.width + b.width) / 2 + gap;
  const halfH = (a.height + b.height) / 2 + gap;
  const rx = halfW / Math.max(Math.abs(ux), 0.05);
  const ry = halfH / Math.max(Math.abs(uy), 0.05);
  return Math.min(rx, ry);
}

function springSpacing(score: number, scale: number) {
  return scale * (0.15 + 3 * Math.exp(-4.5 * score));
}

function rectOverlapMetrics(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  gap: number,
): { ox: number; oy: number; clearance: number } {
  const needX = (aw + bw) / 2 + gap;
  const needY = (ah + bh) / 2 + gap;
  const adx = Math.abs(bx - ax);
  const ady = Math.abs(by - ay);
  const ox = needX - adx;
  const oy = needY - ady;
  if (ox > 0 && oy > 0) {
    return { ox, oy, clearance: -Math.min(ox, oy) };
  }
  const gx = Math.max(0, adx - needX);
  const gy = Math.max(0, ady - needY);
  return { ox, oy, clearance: Math.hypot(gx, gy) };
}

function evaluateCandidate(
  px: number,
  py: number,
  width: number,
  height: number,
  placed: readonly PhysicsCardNode[],
  gap: number,
): { overlapScore: number; minClearance: number } {
  let overlapScore = 0;
  let minClearance = Infinity;
  for (const other of placed) {
    const { ox, oy, clearance } = rectOverlapMetrics(
      px,
      py,
      width,
      height,
      other.x,
      other.y,
      other.width,
      other.height,
      gap,
    );
    if (ox > 0 && oy > 0) {
      overlapScore += ox * oy + Math.min(ox, oy);
    }
    if (clearance < minClearance) {
      minClearance = clearance;
    }
  }
  return {
    overlapScore,
    minClearance: placed.length ? minClearance : 0,
  };
}

/**
 * Computes and assigns an initial `(x, y)` seed position for a card node.
 * Preserves existing coordinates for pinned or already-saved nodes.
 */
export function seedPosition(
  node: PhysicsCardNode,
  existingNodes: readonly PhysicsCardNode[],
  edges: readonly PhysicsEdge[],
  gap = DEFAULT_GAP,
): { x: number; y: number } {
  if (node.pinned || node.hasSavedPosition) {
    node.savedX ??= node.x;
    node.savedY ??= node.y;
    return { x: node.x, y: node.y };
  }

  const placed = existingNodes.filter(
    (n) => n.id !== node.id && Number.isFinite(n.x) && Number.isFinite(n.y),
  );
  const placedById = new Map<string, PhysicsCardNode>();
  for (const n of placed) placedById.set(n.id, n);

  // Gather placed semantic neighbors weighted by attraction strength.
  const neighborWeights = new Map<string, number>();
  for (const edge of edges) {
    if (edge.similarity <= 0) continue;
    let otherId: string | null = null;
    if (edge.source === node.id) otherId = edge.target;
    else if (edge.target === node.id) otherId = edge.source;
    if (!otherId || !placedById.has(otherId)) continue;
    const prev = neighborWeights.get(otherId) ?? 0;
    if (edge.similarity > prev) neighborWeights.set(otherId, edge.similarity);
  }

  if (neighborWeights.size > 0) {
    let weightSum = 0;
    let cx = 0;
    let cy = 0;
    let widthSum = node.width;
    let heightSum = node.height;
    for (const [id, w] of neighborWeights) {
      const n = placedById.get(id)!;
      cx += n.x * w;
      cy += n.y * w;
      weightSum += w;
      widthSum += n.width;
      heightSum += n.height;
    }
    cx /= weightSum;
    cy /= weightSum;

    const count = neighborWeights.size + 1;
    const avgWidth = widthSum / count;
    const avgHeight = heightSum / count;
    const radius = (avgWidth + avgHeight) / 2 + 30;
    const baseAngle = hashAngle(node.id);

    const candidates: Array<{ x: number; y: number; dist: number }> = [];
    if (neighborWeights.size > 1) {
      candidates.push({ x: cx, y: cy, dist: 0 });
    }
    for (let k = 0; k < 12; k++) {
      const theta = baseAngle + (k * Math.PI * 2) / 12;
      candidates.push({
        x: cx + radius * Math.cos(theta),
        y: cy + radius * Math.sin(theta),
        dist: radius,
      });
    }

    let best = candidates[0];
    let bestOverlap = Infinity;
    let bestDist = Infinity;
    for (const c of candidates) {
      const { overlapScore } = evaluateCandidate(
        c.x,
        c.y,
        node.width,
        node.height,
        placed,
        gap,
      );
      if (
        overlapScore < bestOverlap - 1e-6 ||
        (Math.abs(overlapScore - bestOverlap) <= 1e-6 && c.dist < bestDist)
      ) {
        best = c;
        bestOverlap = overlapScore;
        bestDist = c.dist;
      }
    }

    node.x = best.x;
    node.y = best.y;
    node.savedX ??= best.x;
    node.savedY ??= best.y;
    return { x: best.x, y: best.y };
  }

  // Unlinked note with no existing placed nodes: start near origin.
  if (placed.length === 0) {
    node.x = 0;
    node.y = 0;
    node.savedX ??= 0;
    node.savedY ??= 0;
    return { x: 0, y: 0 };
  }

  // Unlinked note with existing cards: scan rings in open space around occupied center.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of placed) {
    minX = Math.min(minX, n.x - n.width / 2);
    maxX = Math.max(maxX, n.x + n.width / 2);
    minY = Math.min(minY, n.y - n.height / 2);
    maxY = Math.max(maxY, n.y + n.height / 2);
  }
  const bx = (minX + maxX) / 2;
  const by = (minY + maxY) / 2;
  const occupiedRadius = Math.hypot(maxX - minX, maxY - minY) / 2;
  const startR = Math.max(150, Math.min(240, occupiedRadius + 90));
  const rings = [startR, startR + 45, startR + 95, startR + 155, startR + 230];
  if (occupiedRadius + 90 > startR + 155) {
    rings.push(occupiedRadius + 100, occupiedRadius + 165);
  }

  const baseAngle = hashAngle(node.id);
  let bestX = bx + rings[0] * Math.cos(baseAngle);
  let bestY = by + rings[0] * Math.sin(baseAngle);
  let bestScore = -Infinity;

  for (const r of rings) {
    const steps = 16;
    for (let k = 0; k < steps; k++) {
      const theta = baseAngle + (k * Math.PI * 2) / steps;
      const px = bx + r * Math.cos(theta);
      const py = by + r * Math.sin(theta);
      const { overlapScore, minClearance } = evaluateCandidate(
        px,
        py,
        node.width,
        node.height,
        placed,
        gap,
      );
      const score =
        overlapScore > 0
          ? -10000 - overlapScore - 0.1 * r
          : Math.min(minClearance, 85) - 0.35 * r;
      if (score > bestScore) {
        bestScore = score;
        bestX = px;
        bestY = py;
      }
    }
  }

  node.x = bestX;
  node.y = bestY;
  node.savedX ??= bestX;
  node.savedY ??= bestY;
  return { x: bestX, y: bestY };
}

/**
 * Cold start or bulk import. Fill an expanding spiral sized to the mean
 * card footprint. The old ring search tested every earlier card against
 * up to 112 possible positions for every isolated note. Place compact
 * connected groups around the same seed, then let actual forces refine it.
 * A handful of missing cards among saved ones still use precise local seeds.
 */
export function seedCloud(
  nodes: PhysicsCardNode[],
  edges: readonly PhysicsEdge[],
  spacing = 1,
): void {
  const unplaced = nodes.filter(n => !n.pinned && !n.hasSavedPosition);
  if (!unplaced.length) return;
  if (unplaced.length < 24 && unplaced.length < nodes.length) {
    const placed = nodes.filter(n => n.pinned || n.hasSavedPosition);
    for (const n of unplaced) {
      seedPosition(n, placed, edges);
      placed.push(n);
    }
    return;
  }

  const neighbors = new Map<string, string[]>();
  const positioned = new Map<string, PhysicsCardNode>();
  for (const n of nodes) {
    if (n.pinned || n.hasSavedPosition) positioned.set(n.id, n);
    neighbors.set(n.id, []);
  }
  for (const edge of edges) {
    neighbors.get(edge.source)?.push(edge.target);
    neighbors.get(edge.target)?.push(edge.source);
  }
  const w = unplaced.reduce((s, n) => s + n.width, 0) / unplaced.length + 54 * spacing;
  const h = unplaced.reduce((s, n) => s + n.height, 0) / unplaced.length + 41 * spacing;
  const angle = Math.PI * (3 - Math.sqrt(5));
  let seeds = 0;
  for (const n of unplaced) {
    let x = 0, y = 0, count = 0;
    for (const id of neighbors.get(n.id) ?? []) {
      const neighbor = positioned.get(id);
      if (!neighbor) continue;
      x += neighbor.x;
      y += neighbor.y;
      count++;
    }
    const theta = seeds * angle;
    const radius = Math.sqrt(seeds++ / Math.PI);
    // Blend a local seed into the global spiral so duplicate text
    // around one strong hub never starts as a single overloaded point.
    const local = count ? .72 : 0;
    n.x = (count ? local * x / count : 0) + (1 - local) * Math.cos(theta) * radius * w;
    n.y = (count ? local * y / count : 0) + (1 - local) * Math.sin(theta) * radius * h;
    n.savedX = n.x;
    n.savedY = n.y;
    positioned.set(n.id, n);
  }
}

// A pair interacts only if the gap between its rectangles is smaller on
// both axes than the relevant force range. Bucketing centers in cells at
// least one maximum interaction distance wide limits visits to nine cells.
// Rebuild for each pass: integration, projection and drag all move cards.
function visitPairs(
  nodes: PhysicsCardNode[],
  canMove: boolean[],
  padding: number,
  visit: (i: number, j: number) => void,
): void {
  const nearby = (i: number, j: number) => {
    if (!canMove[i] && !canMove[j]) return;
    const a = nodes[i], b = nodes[j];
    if (Math.abs(a.x - b.x) < (a.width + b.width) / 2 + padding &&
        Math.abs(a.y - b.y) < (a.height + b.height) / 2 + padding) visit(i, j);
  };
  if (nodes.length <= 48) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) nearby(i, j);
    }
    return;
  }

  let w = 1, h = 1;
  for (const n of nodes) {
    w = Math.max(w, n.width + padding);
    h = Math.max(h, n.height + padding);
  }
  const rows = new Map<number, Map<number, number>>();
  const next = new Int32Array(nodes.length);
  // Linked lists of indices avoid a separate array allocation per cell.
  for (let i = nodes.length - 1; i >= 0; i--) {
    const x = Math.floor(nodes[i].x / w), y = Math.floor(nodes[i].y / h);
    for (let dy = -1; dy <= 1; dy++) {
      const row = rows.get(y + dy);
      if (!row) continue;
      for (let dx = -1; dx <= 1; dx++) {
        for (let j = row.get(x + dx) ?? -1; j >= 0; j = next[j]) nearby(i, j);
      }
    }
    let row = rows.get(y);
    if (!row) rows.set(y, row = new Map());
    next[i] = row.get(x) ?? -1;
    row.set(x, i);
  }
}

// When many cards compete for the same anchor, iterative projection can
// leave a few touching even after many passes. Keep pins and already clear
// cards fixed. For each remaining card, choose the shorter escape along
// either axis from the union of intervals blocked by earlier cards.
function separateRemaining(nodes: PhysicsCardNode[], canMove: boolean[], gap: number) {
  const placed = nodes.filter((_, i) => !canMove[i]);
  const horizontal: [number, number][] = [], vertical: [number, number][] = [];
  function escape(intervals: [number, number][]): number {
    intervals.sort(([a], [b]) => a - b);
    let start = Infinity, end = -Infinity;
    for (const [lo, hi] of intervals) {
      if (lo > end) {
        if (lo >= 0) break;
        start = lo;
      }
      end = Math.max(end, hi);
    }
    return Math.abs(start) < end ? start : end;
  }
  for (let i = 0; i < nodes.length; i++) {
    if (!canMove[i]) continue;
    const n = nodes[i];
    horizontal.length = vertical.length = 0;
    let overlap = false;
    for (const other of placed) {
      const dx = other.x - n.x, dy = other.y - n.y;
      const w = (other.width + n.width) / 2 + gap;
      const h = (other.height + n.height) / 2 + gap;
      if (Math.abs(dy) < h) horizontal.push([dx - w, dx + w]);
      if (Math.abs(dx) < w) vertical.push([dy - h, dy + h]);
      if (Math.abs(dx) < w && Math.abs(dy) < h) overlap = true;
    }
    if (overlap) {
      const dx = escape(horizontal), dy = escape(vertical);
      if (Math.abs(dx) < Math.abs(dy)) n.x += dx;
      else n.y += dy;
    }
    placed.push(n);
  }
}

// Simultaneous fixed pins may intentionally overlap. Never move either
// except during an explicit Auto place operation.
function project(
  nodes: PhysicsCardNode[],
  canMove: boolean[],
  gap: number,
  strength: number,
  kings?: Set<string>,
): boolean {
  let moved = false;
  visitPairs(nodes, canMove, gap, (i, j) => {
    const a = nodes[i], b = nodes[j];
    const dx = b.x - a.x, dy = b.y - a.y;
    const ox = (a.width + b.width) / 2 + gap - Math.abs(dx);
    const oy = (a.height + b.height) / 2 + gap - Math.abs(dy);
    if (ox <= 0 || oy <= 0) return;
    const kingA = kings?.has(a.id);
    const kingB = kings?.has(b.id);
    const share = !canMove[i] ? 0 : !canMove[j] ? 1
      : kingA !== kingB ? (kingA ? 0 : 1)
      : a.isNew && !b.isNew ? .8 : b.isNew && !a.isNew ? .2 : .5;
    const axis = ox <= oy ? "x" : "y";
    const sign = Math.sign(axis === "x" ? dx : dy) || hashSign(a.id, b.id, axis);
    const step = sign * (Math.min(ox, oy) + 1e-3) * strength;
    a[axis] -= share * step;
    b[axis] += (1 - share) * step;
    moved = true;
  });
  return moved;
}

function polish(nodes: PhysicsCardNode[], canMove: boolean[], gap: number, kings?: Set<string>) {
  for (let pass = 0; pass < 24; pass++) {
    if (!project(nodes, canMove, gap, 1, kings)) return;
  }
  separateRemaining(nodes, canMove, gap);
}

// Only a blocked follower needs to test new positions. Index the settled
// rectangles once, using cells at least one collision width and height wide.
function settledCards(nodes: PhysicsCardNode[], gap: number) {
  let w = 1, h = 1;
  for (const n of nodes) {
    w = Math.max(w, n.width + gap);
    h = Math.max(h, n.height + gap);
  }
  const cells = new Map<string, PhysicsCardNode[]>();
  function add(n: PhysicsCardNode) {
    const key = Math.floor(n.x / w) + ":" + Math.floor(n.y / h);
    const cell = cells.get(key);
    if (cell) cell.push(n);
    else cells.set(key, [n]);
  }
  for (const n of nodes) add(n);
  function occupied(
    n: PhysicsCardNode, x: number, y: number, accept?: (other: PhysicsCardNode) => boolean,
  ) {
    const col = Math.floor(x / w), row = Math.floor(y / h);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const cell = cells.get((col + dx) + ":" + (row + dy));
      if (!cell) continue;
      for (const other of cell) {
        if (other !== n && Math.abs(x - other.x) < (n.width + other.width) / 2 + gap &&
            Math.abs(y - other.y) < (n.height + other.height) / 2 + gap &&
            (!accept || accept(other))) return true;
      }
    }
    return false;
  }
  return { add, occupied };
}

type PinPull = { pinId: string; score: number; cosine: number };
export type PinWinners = ReadonlyMap<string, PinPull>;

// Select exactly one live pin per floating card. Position and nomination
// order have no influence, even when the top two scores are nearly equal.
export function resolvePinGravity(
  nodes: readonly Pick<PhysicsCardNode, "id" | "pinned">[],
  edges: PhysicsEdge[],
  candidates?: PinCandidates,
  previous?: PinWinners,
): { winners: PinWinners; changedFollowers: Set<string> } {
  const pulls = new Map<string, PinPull>();
  const pins = new Map<string, typeof nodes[number]>();
  for (const node of nodes) if (node.pinned) pins.set(node.id, node);

  function consider(id: string, pinId: string, score: number, cosine: number) {
    if (!pins.has(pinId) || pins.has(id)) return;
    const best = pulls.get(id);
    if (!best || score > best.score ||
        (score === best.score && (cosine > best.cosine ||
          (cosine === best.cosine && pinId < best.pinId)))) {
      pulls.set(id, { pinId, score, cosine });
    }
  }

  if (pins.size && candidates) {
    const strongest = candidates.strongest?.(pins);
    for (const note of nodes) {
      if (note.pinned) continue;
      if (strongest) {
        const match = strongest.get(note.id);
        if (match) consider(note.id, match.id, match.similarity, match.rawCosine);
        continue;
      }
      // Lists are sorted by decreasing attraction. Visit all exact ties.
      for (const match of candidates.get(note.id, pins) ?? []) {
        if (match.similarity < (pulls.get(note.id)?.score ?? 0)) break;
        consider(note.id, match.id, match.similarity, match.rawCosine);
      }
    }
  } else if (pins.size) {
    // Standalone physics callers can supply just the sparse graph.
    for (const { source, target, similarity } of edges) {
      if (source === target || similarity <= 0) continue;
      consider(source, target, similarity, similarity);
      consider(target, source, similarity, similarity);
    }
  }
  // A new duplicate title, for example, can invalidate a wikilink between
  // two untouched cards. Compare actual assignments, including lost matches
  // and winners that never appeared in the sparse edge list.
  const changedFollowers = new Set<string>();
  if (previous && (previous.size || pulls.size)) {
    for (const { id, pinned } of nodes) {
      if (!pinned && previous.get(id)?.pinId !== pulls.get(id)?.pinId) changedFollowers.add(id);
    }
  }
  return { winners: pulls, changedFollowers };
}

/**
 * 2D Settled Gravity simulation for one Space.
 * Combines semantic springs, short-range repulsion, remembered anchors,
 * active-neighborhood gating, and iterative AABB collision resolution.
 */
export class SpaceSimulation {
  nodes: PhysicsCardNode[];
  edges: PhysicsEdge[];
  activeIds?: Set<string>;
  ticks: number;
  settled: boolean;

  private mode: "instant" | "space";
  private nodeDistanceScale: number;
  private rebalanceSpacing: boolean;
  private gap: number;
  private extraSpace: number;
  private stiffness: number;
  private existingAnchor: number;
  private newAnchor: number;
  private repulsionRange: number;
  private repulsionStrength: number;
  private damping: number;
  private collisionStrength: number;
  private overlapStiffness: number;
  private maxStep: number;
  private minTicks: number;
  private settleSpeed: number;
  private maxTicks: number;
  private linkedPairs: Set<number>;
  private readonly indexById: Map<string, number>;
  private pinPulls = new Map<string, { pin: PhysicsCardNode; score: number }>();
  private pins: PhysicsCardNode[];
  private peerScale = new Map<string, number>();
  private activeNeighbors = new Set<string>();
  private translatePin?: () => boolean;
  private adaptiveSpeed: boolean;
  private spaceCenterX: number;
  private spaceCenterY: number;
  private kingAutoPlace?: KingAutoPlaceConfig;
  private kingDistanceScale: number;
  private kingGap: number;
  private kingLinkedPairs: Set<number>;
  private kingCenterX: number;
  private kingCenterY: number;
  private finish?: {
    elapsed: number;
    duration: number;
    positions: { x: number; y: number; dx: number; dy: number }[];
  };

  constructor(
    nodes: PhysicsCardNode[],
    edges: PhysicsEdge[],
    options: PhysicsOptions = {},
  ) {
    this.nodes = nodes.map((n) => ({
      ...n,
      vx: n.vx ?? 0,
      vy: n.vy ?? 0,
      savedX: n.savedX ?? n.x,
      savedY: n.savedY ?? n.y,
    }));
    this.edges = edges.filter(
      (e) => e.source !== e.target && e.similarity > 0,
    );
    this.adaptiveSpeed = options.maxStep === undefined;
    this.indexById = new Map(this.nodes.map((node, i) => [node.id, i]));
    this.linkedPairs = new Set<number>();
    const pairKey = (a: string, b: string) => {
      const i = this.indexById.get(a)!, j = this.indexById.get(b)!;
      return Math.min(i, j) * this.nodes.length + Math.max(i, j);
    };
    const winners = options.pinWinners ?? resolvePinGravity(this.nodes, this.edges, options.pinCandidates).winners;
    this.pins = this.nodes.filter(n => n.pinned);
    const pins = new Set(this.pins.map(n => n.id));
    const degrees = new Map<string, number>();
    for (const { source, target } of this.edges) {
      if (options.activeIds?.has(source)) this.activeNeighbors.add(target);
      if (options.activeIds?.has(target)) this.activeNeighbors.add(source);
      if (pins.has(source) || pins.has(target)) continue;
      degrees.set(source, (degrees.get(source) ?? 0) + 1);
      degrees.set(target, (degrees.get(target) ?? 0) + 1);
      this.linkedPairs.add(pairKey(source, target));
    }
    for (const [id, { pinId, score }] of winners) {
      // Bind once to the solver's own mutable node, including during a drag.
      const pinIndex = this.indexById.get(pinId);
      if (pinIndex === undefined || !pins.has(pinId) || pins.has(id) || !this.indexById.has(id)) continue;
      const pin = this.nodes[pinIndex];
      this.pinPulls.set(id, { pin, score });
      // Bound total peer attraction so a dense cluster cannot hold a note
      // against its preferred pin. Repulsion and collisions stay full strength.
      this.peerScale.set(id, 0.5 / Math.max(1, degrees.get(id) ?? 0));
      if (options.activeIds?.has(pin.id)) this.activeNeighbors.add(id);
      this.linkedPairs.add(pairKey(id, pin.id));
    }

    let dxSum = 0;
    let dySum = 0;
    for (const n of this.nodes) {
      dxSum += n.x;
      dySum += n.y;
    }
    this.spaceCenterX = this.nodes.length >= 2 ? dxSum / this.nodes.length : 0;
    this.spaceCenterY = this.nodes.length >= 2 ? dySum / this.nodes.length : 0;

    this.nodeDistanceScale = clamp(options.nodeDistanceScale ?? 1, 0.4, 3.0);
    this.rebalanceSpacing = Boolean(options.rebalanceSpacing);

    this.kingAutoPlace = options.kingAutoPlace;
    this.kingDistanceScale = clamp(
      options.kingAutoPlace?.kingDistanceScale ?? 1,
      0.4,
      3.0,
    );
    this.kingLinkedPairs = new Set<number>();
    let kxSum = 0;
    let kySum = 0;
    let kCount = 0;
    if (this.kingAutoPlace) {
      for (const e of this.kingAutoPlace.kingEdges) {
        if (e.source === e.target || e.similarity <= 0) continue;
        this.kingLinkedPairs.add(pairKey(e.source, e.target));
      }
      for (const n of this.nodes) {
        if (this.kingAutoPlace.kingIds.has(n.id)) {
          kxSum += n.x;
          kySum += n.y;
          kCount += 1;
        }
      }
    }
    this.kingCenterX = kCount >= 2 ? kxSum / kCount : 0;
    this.kingCenterY = kCount >= 2 ? kySum / kCount : 0;
    this.activeIds = options.activeIds;
    this.ticks = 0;
    this.settled = false;

    const isSpace = options.mode === "space";
    this.mode = isSpace ? "space" : "instant";
    this.gap =
      options.gap ??
      (this.nodeDistanceScale === 1
        ? DEFAULT_GAP
        : Math.max(
            8,
            Math.round(DEFAULT_GAP * Math.min(this.nodeDistanceScale, 1.8)),
          ));
    this.kingGap =
      this.kingDistanceScale === 1
        ? this.gap
        : Math.max(
            8,
            Math.round(DEFAULT_GAP * Math.min(this.kingDistanceScale, 1.6)),
          );
    this.extraSpace =
      options.extraSpace ?? DEFAULT_EXTRA_SPACE * this.nodeDistanceScale;
    this.stiffness =
      options.stiffness ??
      (isSpace ? SPACE_PHYSICS_DEFAULTS.stiffness : DEFAULT_STIFFNESS);
    this.existingAnchor =
      options.existingAnchor ??
      (isSpace
        ? SPACE_PHYSICS_DEFAULTS.existingAnchor
        : DEFAULT_EXISTING_ANCHOR);
    this.newAnchor =
      options.newAnchor ??
      (isSpace ? SPACE_PHYSICS_DEFAULTS.newAnchor : DEFAULT_NEW_ANCHOR);
    this.repulsionRange =
      options.repulsionRange ??
      (isSpace
        ? SPACE_PHYSICS_DEFAULTS.repulsionRange
        : DEFAULT_REPULSION_RANGE) * this.nodeDistanceScale;
    this.repulsionStrength =
      options.repulsionStrength ??
      (isSpace
        ? SPACE_PHYSICS_DEFAULTS.repulsionStrength
        : DEFAULT_REPULSION_STRENGTH);
    this.damping =
      options.damping ??
      (isSpace ? SPACE_PHYSICS_DEFAULTS.damping : DEFAULT_DAMPING);
    this.collisionStrength = clamp(
      options.collisionStrength ?? DEFAULT_COLLISION_STRENGTH,
      0.05,
      1,
    );
    this.overlapStiffness =
      options.overlapStiffness ?? SPACE_PHYSICS_DEFAULTS.overlapStiffness;
    this.maxStep =
      options.maxStep ?? (isSpace ? SPACE_PHYSICS_DEFAULTS.maxStep : MAX_STEP);
    this.minTicks =
      options.minTicks ?? (isSpace ? SPACE_PHYSICS_DEFAULTS.minTicks : 0);
    this.settleSpeed =
      options.settleSpeed ??
      (isSpace ? SPACE_PHYSICS_DEFAULTS.settleSpeed : 0.08);
    // Multiple followers may still be sliding around their pin after the
    // usual travel budget. Allow a longer tail, with a hard stop for cycles.
    const regrouping = this.pinPulls.size > 0 && !this.kingAutoPlace;
    const motionBudget = SPACE_PHYSICS_DEFAULTS.maxTicks * (regrouping ? 2 : 1);
    this.maxTicks = options.maxTicks ?? (isSpace ? motionBudget : DEFAULT_MAX_TICKS);
    if (options.pinOrigin && !this.kingAutoPlace && !this.rebalanceSpacing && !this.activeIds &&
        this.adaptiveSpeed && this.stiffness > 0 && this.damping > 0 &&
        this.nodes.every(n => n.hasSavedPosition && !n.isNew && !n.vx && !n.vy)) {
      this.translatePin = this.isolatedPinMove(options.pinOrigin);
    }
  }

  // Translation preserves every distance within a settled group. Use it
  // only when the swept area stays clear of other cards and their forces.
  private isolatedPinMove(origin: Point & { id: string }) {
    const held = this.pins.find(n => n.id === origin.id);
    if (!held) return;
    const follows = (id: string) => this.pinPulls.get(id)?.pin === held;
    const others = this.nodes.filter(n => n !== held && !follows(n.id));
    // A peer without a pin can still attract a member across groups.
    const unbound = new Set(others.filter(n => !n.pinned && !this.pinPulls.has(n.id)).map(n => n.id));
    if (unbound.size && this.edges.some(({ source, target }) =>
        (follows(source) && unbound.has(target)) || (follows(target) && unbound.has(source)))) return;

    let left = origin.x - held.width / 2, right = origin.x + held.width / 2;
    let bottom = origin.y - held.height / 2, top = origin.y + held.height / 2;
    let reach = 0;
    const followers: { n: PhysicsCardNode; x: number; y: number; radius: number }[] = [];
    for (const n of this.nodes) {
      if (!follows(n.id)) continue;
      left = Math.min(left, n.x - n.width / 2);
      right = Math.max(right, n.x + n.width / 2);
      bottom = Math.min(bottom, n.y - n.height / 2);
      top = Math.max(top, n.y + n.height / 2);
      const radius = Math.hypot(n.x - origin.x, n.y - origin.y);
      reach = Math.max(reach, radius);
      followers.push({ n, x: n.x, y: n.y, radius });
    }
    const pad = this.gap + Math.max(this.repulsionRange, springSpacing(0, this.extraSpace));
    return () => {
      const dx = held.x - origin.x, dy = held.y - origin.y;
      for (const other of others) {
        const { x, y, width, height } = other;
        if (x + width / 2 > left + Math.min(0, dx) - pad &&
            x - width / 2 < right + Math.max(0, dx) + pad &&
            y + height / 2 > bottom + Math.min(0, dy) - pad &&
            y - height / 2 < top + Math.max(0, dy) + pad) return false;
        // Even with clear rectangles a long move could put an outer
        // follower closer to the wrong pin. Fall back without reranking.
        const d = Math.hypot(x - held.x, y - held.y);
        if (other.pinned && d <= 2 * reach && followers.some(f =>
            Math.hypot(x - f.x - dx, y - f.y - dy) <= f.radius &&
            Math.hypot(x - f.x, y - f.y) >= f.radius)) return false;
        const owner = this.pinPulls.get(other.id)?.pin;
        if (owner) {
          const radius = Math.hypot(x - owner.x, y - owner.y);
          if (d <= radius && Math.hypot(x - origin.x, y - origin.y) >= radius) return false;
        }
      }
      for (const { n, x, y } of followers) {
        n.x = x + dx;
        n.y = y + dy;
      }
      return true;
    };
  }

  private computeMovableMask(): boolean[] {
    const n = this.nodes.length;
    const canMove = new Array<boolean>(n).fill(false);

    if (this.kingAutoPlace) {
      for (let i = 0; i < n; i++) {
        const node = this.nodes[i];
        canMove[i] = this.kingAutoPlace.kingIds.has(node.id) || !node.pinned;
      }
      return canMove;
    }

    if (!this.activeIds) {
      for (let i = 0; i < n; i++) {
        canMove[i] = !this.nodes[i].pinned;
      }
      return canMove;
    }

    if (this.activeIds.size === 0) {
      return canMove;
    }

    const activeIndices: number[] = [];
    for (let i = 0; i < n; i++) {
      if (this.activeIds.has(this.nodes[i].id)) {
        activeIndices.push(i);
        if (!this.nodes[i].pinned) canMove[i] = true;
      }
    }

    for (let i = 0; i < n; i++) {
      if (canMove[i] || this.nodes[i].pinned) continue;
      const ni = this.nodes[i];
      if (this.activeNeighbors.has(ni.id)) {
        canMove[i] = true;
        continue;
      }
      for (const aIdx of activeIndices) {
        const na = this.nodes[aIdx];
        const { d, ux, uy } = unitVector(
          ni.x,
          ni.y,
          na.x,
          na.y,
          ni.id,
          na.id,
        );
        const bij = directionalAllowance(ni, na, ux, uy, this.gap);
        const { ox, oy } = rectOverlapMetrics(
          ni.x,
          ni.y,
          ni.width,
          ni.height,
          na.x,
          na.y,
          na.width,
          na.height,
          this.gap,
        );
        if (
          d < bij + Math.max(NEIGHBOR_ACTIVE_PADDING, this.repulsionRange) ||
          (ox > 0 && oy > 0)
        ) {
          canMove[i] = true;
          break;
        }
      }
    }

    return canMove;
  }

  private maxOverlap(canMove: boolean[]): number {
    let max = 0;
    visitPairs(this.nodes, canMove, this.gap, (i, j) => {
      const a = this.nodes[i], b = this.nodes[j];
      max = Math.max(max, Math.min(
        (a.width + b.width) / 2 + this.gap - Math.abs(a.x - b.x),
        (a.height + b.height) / 2 + this.gap - Math.abs(a.y - b.y),
      ));
    });
    return max;
  }

  // Two adjacent pins can steer a follower in opposite directions. Projection
  // can then undo every step of its journey toward the actual winner.
  private retryBlockedFollowers(canMove: boolean[]) {
    // Preserve single steps, disabled forces and explicit speed limits.
    if (this.pins.length < 2 || this.maxTicks <= 1 || !this.adaptiveSpeed ||
        this.stiffness <= 0 || this.damping <= 0) return false;
    const gap = this.gap;
    let index: ReturnType<typeof settledCards> | undefined;
    let moved = false;
    for (const [id, { pin, score }] of this.pinPulls) {
      const i = this.indexById.get(id)!;
      if (!canMove[i] || score <= 0) continue;
      const n = this.nodes[i];
      const { d, ux, uy } = unitVector(n.x, n.y, pin.x, pin.y, id, pin.id);
      const spacing = springSpacing(score, this.extraSpace);
      const target = directionalAllowance(n, pin, ux, uy, gap) + spacing;
      if (d < 2 * target) continue;

      // A gap-sized step catches a pin in contact. A second probe covers
      // followers held off the obstacle by its short-range repulsion.
      index ??= settledCards(this.nodes, gap);
      const cards = index;
      const fixedAhead = (other: PhysicsCardNode) => {
        // Auto place has also finished positioning its pins by now.
        if (!other.pinned || other === pin) return false;
        // A compressed cushion behind the card cannot block forward travel.
        return (other.x - n.x) * ux > 0 || (other.y - n.y) * uy > 0;
      };
      const blocked = (step: number) => cards.occupied(n, n.x + ux * step, n.y + uy * step, fixedAhead);
      if (!blocked(gap) && !blocked(Math.min(d - target, this.repulsionRange / 2))) continue;

      // Try the original approach first, then fan out to either side. Keep
      // every other card in place, including earlier successful retries.
      const angle = Math.atan2((n.savedY ?? n.y) - pin.y, (n.savedX ?? n.x) - pin.x);
      for (let k = 0; k < 24; k++) {
        // Approach at 0, +15, -15, +30, -30, ... degrees from that ray.
        const theta = angle + (k % 2 ? k + 1 : -k) * Math.PI / 24;
        const x = Math.cos(theta), y = Math.sin(theta);
        const radius = directionalAllowance(n, pin, x, y, gap) + spacing;
        const nx = pin.x + radius * x, ny = pin.y + radius * y;
        if (radius >= d - gap || cards.occupied(n, nx, ny)) continue;
        n.x = nx;
        n.y = ny;
        n.vx = n.vy = 0;
        // Old buckets hold references, so exact checks see this new position.
        cards.add(n);
        moved = true;
        break;
      }
    }
    return moved;
  }

  step(dtScale = 1): boolean {
    if (this.settled) return true;

    const dt = clamp(dtScale, 0.2, 2.2);
    const count = this.nodes.length;
    if (this.finish) {
      this.ticks = Math.min(this.maxTicks, this.ticks + dt);
      this.finish.elapsed += dt;
      const t = Math.min(1, this.finish.elapsed / this.finish.duration);
      const ease = t * t * (3 - 2 * t);
      for (const [i, pos] of this.finish.positions.entries()) {
        this.nodes[i].x = pos.x + ease * pos.dx;
        this.nodes[i].y = pos.y + ease * pos.dy;
      }
      this.settled = t >= 1;
      return this.settled;
    }
    if (count === 0 || this.ticks >= this.maxTicks) {
      this.ticks = Math.min(this.ticks, this.maxTicks);
      this.settled = true;
      return true;
    }

    if (this.translatePin) {
      if (this.translatePin()) {
        this.settled = true;
        return true;
      }
      // Stay with full physics after first contact during a live drag.
      this.translatePin = undefined;
    }
    const canMove = this.computeMovableMask();
    const fx = new Float64Array(count);
    const fy = new Float64Array(count);
    const pinTravel = new Float64Array(count);
    const prevX = new Float64Array(count);
    const prevY = new Float64Array(count);
    const indexById = this.indexById;

    for (let i = 0; i < count; i++) {
      prevX[i] = this.nodes[i].x;
      prevY[i] = this.nodes[i].y;
    }

    // 1. A strong match docks close to the card boundary. A marginal one
    // stays farther away and has much less leverage across a crowded Space.
    const kings = this.kingAutoPlace;
    const springs = (edges: PhysicsEdge[], kingPairs: boolean) => {
      for (const edge of edges) {
        const i = indexById.get(edge.source);
        const j = indexById.get(edge.target);
        if (i === undefined || j === undefined || edge.similarity <= 0) continue;
        // Neither endpoint integrates the force outside the active region.
        if (!canMove[i] && !canMove[j]) continue;
        const a = this.nodes[i], b = this.nodes[j];
        const kingA = kings?.kingIds.has(a.id);
        const kingB = kings?.kingIds.has(b.id);
        if (Boolean(kingA && kingB) !== kingPairs) continue;
        if (!kingPairs && (a.pinned || b.pinned)) continue;

        const score = clamp(edge.similarity, 0, 1);
        const { d, ux, uy } = unitVector(a.x, a.y, b.x, b.y, a.id, b.id);
        const allowance = directionalAllowance(a, b, ux, uy, kingPairs ? this.kingGap : this.gap);
        const spacing = kingPairs ? 48 * this.kingDistanceScale : this.extraSpace;
        const preferred = allowance + springSpacing(score, spacing);
        const delta = d - preferred;
        const gain = score * score / (score * score + 0.22 ** 2);
        const stiffness = kingPairs && this.mode === "space" ? 0.0022 : this.stiffness;
        const limit = this.mode === "space" ? 120 : 220;
        const force = stiffness * gain * limit * Math.tanh(delta / limit);
        // A chain of peers must not pull two different pin groups back
        // together. Preserve short-range separation and within-group links.
        if (force > 0 && !kingPairs) {
          const pinA = this.pinPulls.get(a.id)?.pin;
          const pinB = this.pinPulls.get(b.id)?.pin;
          if (pinA && pinB && pinA !== pinB) continue;
        }
        const pullA = force > 0 ? force * (this.peerScale.get(a.id) ?? 1) : force;
        const pullB = force > 0 ? force * (this.peerScale.get(b.id) ?? 1) : force;
        fx[i] += pullA * ux;
        fy[i] += pullA * uy;
        fx[j] -= pullB * ux;
        fy[j] -= pullB * uy;
      }
    };
    if (kings) springs(kings.kingEdges, true);
    springs(this.edges, false);

    // Only the winner attracts. Other fixed cards remain obstacles.
    for (const [id, { pin, score }] of this.pinPulls) {
      const i = indexById.get(id)!;
      if (!canMove[i]) continue;
      const n = this.nodes[i];
      const { d, ux, uy } = unitVector(n.x, n.y, pin.x, pin.y, id, pin.id);
      const preferred = directionalAllowance(n, pin, ux, uy, this.gap)
        + springSpacing(score, this.extraSpace);
      let dx = (d - preferred) * ux;
      let dy = (d - preferred) * uy;
      // A card exactly behind a fixed rectangle can otherwise get stuck
      // pushing straight into it. Steer toward the nearer free side.
      const travel = Math.hypot(dx, dy);
      if (travel > 0) {
        const ux = dx / travel, uy = dy / travel;
        for (const pin of this.pins) {
          const x = pin.x - n.x, y = pin.y - n.y;
          const ahead = x * ux + y * uy;
          if (ahead <= 0 || ahead >= travel) continue;
          const side = x * uy - y * ux;
          const clearance = directionalAllowance(n, pin, -uy, ux, this.gap);
          if (Math.abs(side) >= clearance ||
              ahead > directionalAllowance(n, pin, ux, uy, this.gap) + clearance) continue;
          const steer = (Math.sign(side) || hashSign(id, pin.id, "y")) * (clearance - Math.abs(side));
          dx -= uy * steer;
          dy += ux * steer;
        }
      }
      const gain = score ** 2 / (score ** 2 + 0.22 ** 2);
      fx[i] += this.stiffness * gain * dx;
      fy[i] += this.stiffness * gain * dy;
      pinTravel[i] = travel;
    }

    // 2. Separate unrelated neighbors by free space between card boundaries.
    // Wide cards need the same breathing room as narrow cards.
    const range = kings
      ? Math.max(this.repulsionRange + this.gap, 220 * this.kingDistanceScale + this.kingGap)
      : this.repulsionRange + this.gap;
    visitPairs(this.nodes, canMove, range, (i, j) => {
      const a = this.nodes[i], b = this.nodes[j];
      const kingA = kings?.kingIds.has(a.id);
      const kingB = kings?.kingIds.has(b.id);
      const kingPair = kingA && kingB;
      const range = kingPair ? 220 * this.kingDistanceScale : this.repulsionRange;
      const gap = kingPair ? this.kingGap : this.gap;
      if (kings && (
        Math.abs(a.x - b.x) >= (a.width + b.width) / 2 + gap + range ||
        Math.abs(a.y - b.y) >= (a.height + b.height) / 2 + gap + range
      )) return;
      const key = i * count + j;
      if ((kingPair ? this.kingLinkedPairs : this.linkedPairs).has(key)) return;
      const { d, ux, uy } = unitVector(a.x, a.y, b.x, b.y, a.id, b.id);
      const allowance = directionalAllowance(a, b, ux, uy, gap);
      const clearance = Math.max(0, d - allowance);
      if (clearance >= range) return;
      const strength = kingPair
        ? (this.mode === "space" ? 0.24 : 12)
        : this.repulsionStrength;
      const force = strength * (1 - clearance / range) ** 2;
      // During Auto place, floating cards yield to kings.
      const pushA = kingPair || !kingB ? force : 2 * force;
      const pushB = kingPair || !kingA ? force : 2 * force;
      if (kingPair || !kingA) {
        fx[i] -= pushA * ux;
        fy[i] -= pushA * uy;
      }
      if (kingPair || !kingB) {
        fx[j] += pushB * ux;
        fy[j] += pushB * uy;
      }
    });

    // 2b. Soft overlap cushion in space mode (smooth velocity push instead of snaps).
    if (this.mode === "space") {
      visitPairs(this.nodes, canMove, Math.max(this.gap, this.kingGap), (i, j) => {
        const ni = this.nodes[i], nj = this.nodes[j];
        const kingI = Boolean(this.kingAutoPlace?.kingIds.has(ni.id));
        const kingJ = Boolean(this.kingAutoPlace?.kingIds.has(nj.id));
        const dx = nj.x - ni.x;
        const dy = nj.y - ni.y;
        const pairGap = this.kingAutoPlace && kingI && kingJ ? this.kingGap : this.gap;
        const needX = (ni.width + nj.width) / 2 + pairGap;
        const needY = (ni.height + nj.height) / 2 + pairGap;
        const ox = needX - Math.abs(dx);
        const oy = needY - Math.abs(dy);
        if (ox <= 0 || oy <= 0) return;
        let ax = 0;
        let ay = 0;
        if (ox <= oy) {
          ax = dx === 0 ? hashSign(ni.id, nj.id, "x") : dx > 0 ? 1 : -1;
        } else {
          ay = dy === 0 ? hashSign(ni.id, nj.id, "y") : dy > 0 ? 1 : -1;
        }
        const { ux, uy } = unitVector(ni.x, ni.y, nj.x, nj.y, ni.id, nj.id);
        const bxRaw = 0.65 * ax + 0.35 * ux;
        const byRaw = 0.65 * ay + 0.35 * uy;
        const bLen = Math.hypot(bxRaw, byRaw) || 1;
        const bx = bxRaw / bLen;
        const by = byRaw / bLen;
        let wi: number;
        let wj: number;
        if (this.kingAutoPlace) {
          if (kingI && kingJ) {
            wi = 0.5;
            wj = 0.5;
          } else if (kingI && !kingJ) {
            wi = 0;
            wj = 1;
          } else if (!kingI && kingJ) {
            wi = 1;
            wj = 0;
          } else if (!canMove[i]) {
            wi = 0;
            wj = 1;
          } else if (!canMove[j]) {
            wi = 1;
            wj = 0;
          } else {
            wi = 0.5;
            wj = 0.5;
          }
        } else if (!canMove[i]) {
          wi = 0;
          wj = 1;
        } else if (!canMove[j]) {
          wi = 1;
          wj = 0;
        } else if (ni.isNew && !nj.isNew) {
          wi = 0.75;
          wj = 0.25;
        } else if (nj.isNew && !ni.isNew) {
          wi = 0.25;
          wj = 0.75;
        } else {
          wi = 0.5;
          wj = 0.5;
        }
        // Several notes can share a preferred position. Give them a
        // firmer cushion near pins while preserving gentle free drift.
        const crowded = this.pinPulls.has(ni.id) || this.pinPulls.has(nj.id);
        const stiffness = kingI && kingJ ? 0.0048
          : this.overlapStiffness * (crowded ? 6 : 1);
        const pushMag = stiffness * Math.min(ox, oy);
        fx[i] -= bx * pushMag * (wi * 2);
        fy[i] -= by * pushMag * (wi * 2);
        fx[j] += bx * pushMag * (wj * 2);
        fy[j] += by * pushMag * (wj * 2);
      });
    }

    // 3. Remembered anchor force (or bounded equilibrium framing for Kings).
    for (let i = 0; i < count; i++) {
      if (!canMove[i]) continue;
      const ni = this.nodes[i];
      if (this.pinPulls.has(ni.id)) {
        // Remember small offsets, never tether a migrant to a distant origin.
        const memory = ni.isNew ? this.newAnchor : this.existingAnchor;
        fx[i] += memory * clamp((ni.savedX ?? ni.x) - ni.x, -48, 48);
        fy[i] += memory * clamp((ni.savedY ?? ni.y) - ni.y, -48, 48);
        continue;
      }
      if (this.kingAutoPlace) {
        if (this.kingAutoPlace.kingIds.has(ni.id)) {
          const centerK =
            (this.mode === "space" ? 0.00032 : 0.018) / this.kingDistanceScale;
          fx[i] += centerK * (this.kingCenterX - ni.x);
          fy[i] += centerK * (this.kingCenterY - ni.y);
        } else {
          const sx = ni.savedX ?? ni.x;
          const sy = ni.savedY ?? ni.y;
          const lambda = ni.isNew
            ? this.newAnchor
            : this.mode === "space"
              ? 0.00005
              : 0.008;
          fx[i] += lambda * (sx - ni.x);
          fy[i] += lambda * (sy - ni.y);
        }
        continue;
      }
      if (this.rebalanceSpacing && !ni.isNew) {
        const centerK =
          (this.mode === "space" ? 0.00026 : 0.014) / this.nodeDistanceScale;
        fx[i] += centerK * (this.spaceCenterX - ni.x);
        fy[i] += centerK * (this.spaceCenterY - ni.y);
        continue;
      }
      const sx = ni.savedX ?? ni.x;
      const sy = ni.savedY ?? ni.y;
      const lambda = ni.isNew ? this.newAnchor : this.existingAnchor;
      fx[i] += lambda * (sx - ni.x);
      fy[i] += lambda * (sy - ni.y);
    }

    // 4 & 5. Active-gated velocity integration, damping, and max-step clamp.
    const decay = Math.pow(this.damping, dt);
    for (let i = 0; i < count; i++) {
      const ni = this.nodes[i];
      if (!canMove[i]) {
        ni.vx = 0;
        ni.vy = 0;
        continue;
      }
      let vx = ((ni.vx ?? 0) + fx[i] * dt) * decay;
      let vy = ((ni.vy ?? 0) + fy[i] * dt) * decay;
      const speed = Math.hypot(vx, vy);
      // Allow very long trips within the tick budget, then brake to the
      // usual glide near the destination. Honor explicit speed limits.
      const extra = this.adaptiveSpeed ? Math.max(0, pinTravel[i] - 120) : 0;
      const limit = this.maxStep + extra * (this.mode === "space" ? 0.03 : 0.2);
      if (speed > limit) {
        const scale = limit / speed;
        vx *= scale;
        vy *= scale;
      }
      ni.vx = vx;
      ni.vy = vy;
      ni.x += vx * dt;
      ni.y += vy * dt;
    }

    // 6. Iterative AABB rectangle collision resolution (instant mode only).
    if (this.mode === "instant") {
      if (project(this.nodes, canMove, this.gap, this.collisionStrength, kings?.kingIds)) {
        project(this.nodes, canMove, this.gap, this.collisionStrength, kings?.kingIds);
      }
    }

    // 7. Measure residual motion and overlap for settle termination.
    let maxSpeed = 0;
    for (let i = 0; i < count; i++) {
      if (!canMove[i]) continue;
      const ni = this.nodes[i];
      const vSpeed = Math.hypot(ni.vx ?? 0, ni.vy ?? 0);
      const stepDist = Math.hypot(ni.x - prevX[i], ni.y - prevY[i]) / dt;
      maxSpeed = Math.max(maxSpeed, vSpeed, stepDist);
    }

    this.ticks += dt;
    // Large clouds converging on one pin may still overlap near the tick
    // budget. Reserve the final second to glide to a clear arrangement
    // instead of teleporting displaced cards on the final frame.
    const glide = Math.min(90, this.maxTicks * .25);
    const tail = this.maxTicks - glide;
    const atTail = this.mode === "space" && this.ticks < this.maxTicks &&
      this.ticks >= tail && this.ticks - dt < tail;
    const moving = this.ticks < this.minTicks || maxSpeed >= this.settleSpeed;
    if (this.ticks < this.maxTicks && !atTail && moving) return false;
    const maxOverlap = this.maxOverlap(canMove);
    // The soft cushion can compress slightly at equilibrium. A stationary
    // group with space between the actual card boundaries is safe to stop.
    const overlapCeiling = this.mode === "instant" ? 0.1
      : this.pinPulls.size && !this.kingAutoPlace ? this.gap * 0.5 : 0.35;
    const crowded = atTail && maxOverlap > this.gap;
    if (!crowded && this.ticks < this.maxTicks && (moving || maxOverlap >= overlapCeiling)) return false;

    // Let unrelated cards finish their normal motion before retrying. A
    // follower can still be trapped when the physics budget runs out.
    const animate = this.mode === "space" &&
      (crowded || (this.pins.length > 1 && this.pinPulls.size > 0));
    const positions = animate ? this.nodes.map(({ x, y }) => ({ x, y, dx: 0, dy: 0 })) : undefined;
    const gap = this.mode === "instant" ? this.gap : 2;
    if (maxOverlap > this.gap - gap + .001) polish(this.nodes, canMove, gap, kings?.kingIds);
    const retried = this.retryBlockedFollowers(canMove);
    if (positions && (retried || crowded)) {
      for (const [i, pos] of positions.entries()) {
        const node = this.nodes[i];
        pos.dx = node.x - pos.x;
        pos.dy = node.y - pos.y;
        node.x = pos.x;
        node.y = pos.y;
        if (crowded) node.vx = node.vy = 0;
      }
      this.finish = { elapsed: 0, duration: crowded ? this.maxTicks - this.ticks : glide, positions };
      return false;
    }
    this.settled = true;
    return true;
  }

  settleAll(maxTicks = this.maxTicks): PhysicsCardNode[] {
    const limit = Math.max(0, maxTicks);
    // The final glide is visual only. It never runs another physics tick.
    while (!this.settled && (this.ticks < limit || (this.finish && limit >= this.maxTicks))) {
      this.step();
    }
    return this.nodes;
  }
}

/**
 * Seeds any unplaced (`!hasSavedPosition`) nodes in input order and runs
 * Settled Gravity until convergence or `maxTicks`.
 */
export function settleSpace2D(
  nodes: readonly PhysicsCardNode[],
  edges: readonly PhysicsEdge[],
  options: PhysicsOptions = {},
): PhysicsCardNode[] {
  const gap = options.gap ?? DEFAULT_GAP;
  const working = nodes.map((n) => ({ ...n }));
  if (working.filter(n => !n.pinned && !n.hasSavedPosition).length >= 24) {
    seedCloud(working, edges, options.nodeDistanceScale);
    return new SpaceSimulation(working, [...edges], options).settleAll();
  }
  const placed: PhysicsCardNode[] = [];

  for (const n of working) {
    if (n.pinned || n.hasSavedPosition) {
      n.savedX ??= n.x;
      n.savedY ??= n.y;
      placed.push(n);
    }
  }

  for (const n of working) {
    if (!n.pinned && !n.hasSavedPosition) {
      seedPosition(n, placed, edges, gap);
      placed.push(n);
    }
  }

  const sim = new SpaceSimulation(working, [...edges], options);
  return sim.settleAll(options.maxTicks);
}

export function settleKingNodes2D(
  nodes: readonly PhysicsCardNode[],
  spaceEdges: readonly PhysicsEdge[],
  kingIds: Set<string>,
  kingEdges: readonly PhysicsEdge[],
  options: PhysicsOptions = {},
): { nodes: PhysicsCardNode[]; settled: boolean; ticks: number } {
  const sim = new SpaceSimulation(
    nodes.map((n) => ({ ...n })),
    [...spaceEdges],
    {
      mode: "space",
      ...options,
      kingAutoPlace: {
        kingIds,
        kingEdges: [...kingEdges],
        kingDistanceScale: options.kingAutoPlace?.kingDistanceScale,
      },
    },
  );
  sim.settleAll(options.maxTicks);
  return {
    nodes: sim.nodes,
    settled: sim.settled,
    ticks: sim.ticks,
  };
}

/**
 * Repair restored positions with no other applied forces. Manual pins
 * and the optional active drag stay fixed, even when they overlap.
 */
export function resolvePairwiseCollisions(
  nodes: readonly PhysicsCardNode[],
  pinnedId?: string,
  gap = DEFAULT_GAP,
): PhysicsCardNode[] {
  const result = nodes.map(n => ({ ...n }));
  const canMove = result.map(n => !n.pinned && n.id !== pinnedId);
  polish(result, canMove, gap);
  return result;
}
