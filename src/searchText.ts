import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types.ts";

export type SearchMatch = { note: AtomicNote; score?: number; direct?: boolean };

// A user entering the full title should reach the note before its references.
// Keep every other result in relevance order, including ties and homonyms.
export function prioritizeTitle(hits: SearchMatch[], target?: AtomicNote): SearchMatch[] {
  if (!target) return hits;
  const at = hits.findIndex(hit => hit.note.id === target.id);
  if (at < 0) return hits;
  return [{ note: target, direct: true }, ...hits.slice(0, at), ...hits.slice(at + 1)];
}

export function searchQuery(value: string) {
  // Bound the work even if a huge document is accidentally pasted into search.
  const query = value.slice(0, 2048).trim();
  if (query.length >= 2 && (
    (query.startsWith('"') && query.endsWith('"')) ||
    (query.startsWith('“') && query.endsWith('”'))
  )) {
    return { text: query.slice(1, -1).trim(), exact: true };
  }
  return { text: query, exact: false };
}

export function recentNotes(notes: readonly AtomicNote[], layout: WorkspaceLayoutFile) {
  return [...notes].sort((a, b) =>
    (layout.notes[b.id]?.captureOrder ?? 0) - (layout.notes[a.id]?.captureOrder ?? 0)
      || b.id.localeCompare(a.id),
  ).slice(0, 8);
}

// The index is derived data. A note can still be found and opened immediately
// after saving or during a slow first load, even if model startup fails.
export function textMatches(notes: readonly AtomicNote[], query: string) {
  const q = query.trim().normalize().toLowerCase();
  if (!q) return [];
  const matches: { note: AtomicNote; offset: number }[] = [];
  for (const note of notes) {
    const text = note.text.normalize().toLowerCase();
    let offset = text.indexOf(q);
    if (offset < 0 && note.markdown) offset = note.markdown.normalize().toLowerCase().indexOf(q);
    if (offset >= 0) matches.push({ note, offset });
  }
  return matches.sort((a, b) => a.offset - b.offset || a.note.id.localeCompare(b.note.id));
}

// Show context around a literal hit, including identifiers near the end of
// long documents. Use the actual matched range rather than lowercased offsets.
export function excerptParts(note: AtomicNote, query: string) {
  const q = query.slice(0, 2048).trim().normalize();
  const pattern = q && new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  let text = note.text.normalize();
  let hit = pattern ? pattern.exec(text) : null;
  if (!hit && pattern && note.markdown) {
    const markdown = note.markdown.normalize().replace(/\s+/g, " ");
    hit = pattern.exec(markdown);
    if (hit) text = markdown;
  }
  const start = Math.max(0, (hit?.index ?? 0) - 22);
  const left = start && /[\uDC00-\uDFFF]/.test(text[start]) ? start - 1 : start;
  const end = Math.min(text.length, left + 136);
  const right = /[\uD800-\uDBFF]/.test(text[end - 1]) ? end - 1 : end;
  const pos = hit?.index ?? right;
  const stop = Math.min(right, pos + (hit?.[0].length ?? 0));
  return {
    before: (left ? "…" : "") + text.slice(left, pos),
    match: text.slice(pos, stop),
    after: text.slice(stop, right) + (right < text.length ? "…" : ""),
  };
}
