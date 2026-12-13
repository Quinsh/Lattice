// Navigation lives only for the current reader. No query goes into the
// Markdown, preferences, draft recovery or the semantic cache.
export type Reading = { id: string; scroll?: number; query?: string; initial?: string };
type History = { past: Reading[]; current: Reading; future: Reading[] };
type Move = { kind: "open"; id: string; query?: string } |
  { kind: "copy"; id: string; text: string } |
  { kind: "follow"; id: string; scroll: number } |
  { kind: "back"; scroll: number } | { kind: "forward"; scroll: number };

export function openReader(id: string, query?: string): History {
  return { past: [], current: { id, query }, future: [] };
}

export function readerHistory(history: History, move: Move): History {
  if (move.kind === "open") return openReader(move.id, move.query);
  if (move.kind === "copy") return { past: [], current: { id: move.id, initial: move.text }, future: [] };
  const { past, future } = history;
  const here = { ...history.current, scroll: move.scroll };
  if (move.kind === "back") {
    if (!past.length) return history;
    return { past: past.slice(0, -1), current: past[past.length - 1], future: [here, ...future] };
  }
  if (move.kind === "forward") {
    if (!future.length) return history;
    return { past: [...past, here], current: future[0], future: future.slice(1) };
  }
  return { past: [...past.slice(-49), here], current: { id: move.id }, future: [] };
}
