import { missingIdentifier } from "./engine/lexicalSearch.ts";
import { textRange } from "./textRange.ts";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types.ts";

export type SearchMatch = { note: AtomicNote; score?: number; direct?: boolean };

// A user typing a unique title should reach the note before its references.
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
export function textMatches(notes: readonly AtomicNote[], query: string, preferWholeCodes = false) {
  const q = query.trim().normalize().toLowerCase();
  if (!q) return [];
  // During model startup, keep XS-123 ahead of an earlier XS-1234.
  // Quoted queries explicitly request literal substrings in source order.
  const codes = preferWholeCodes && /[0-9]/.test(q.normalize("NFKC"));
  const matches: { note: AtomicNote; offset: number; partial: boolean }[] = [];
  for (const note of notes) {
    const text = note.text.normalize().toLowerCase();
    let offset = text.indexOf(q);
    if (offset < 0 && note.previewText && text.includes("[[")) {
      offset = note.previewText.replace(/\s+/g, " ").normalize().toLowerCase().indexOf(q);
    }
    if (offset < 0 && note.markdown) offset = note.markdown.normalize().toLowerCase().indexOf(q);
    if (offset >= 0) matches.push({ note, offset, partial: codes && missingIdentifier(q, note) });
  }
  return matches.sort((a, b) => Number(a.partial) - Number(b.partial)
    || a.offset - b.offset || a.note.id.localeCompare(b.note.id));
}

// Show context around a literal hit, including identifiers near the end of
// long documents. Use the actual matched range rather than lowercased offsets.
export function excerptParts(note: AtomicNote, query: string) {
  const q = query.slice(0, 2048).trim();
  let text = (note.previewText ?? note.text).replace(/\s+/g, " ").normalize();
  let hit = textRange(text, q);
  if (!hit && q && note.markdown) {
    const markdown = note.markdown.normalize().replace(/\s+/g, " ");
    hit = textRange(markdown, q);
    if (hit) text = markdown;
  }
  // The two-line result row can clip a late highlight well before the end
  // of the 136-character excerpt, especially when it also shows a score.
  const shortNote = 64;
  let left = 0;
  if (hit && text.length > shortNote && hit.start > 32) {
    // Prefer a whole word in the leading context. Keep the window bounded
    // for long identifiers and writing systems without spaces.
    const start = hit.start - 32;
    const boundary = text.slice(start - 1, hit.start + 1).search(/\s\S/u);
    left = boundary < 0 ? hit.start - 22 : start + boundary;
    if (/[\uDC00-\uDFFF]/.test(text[left])) left--;
  }
  const end = Math.min(text.length, left + 136);
  const right = /[\uD800-\uDBFF]/.test(text[end - 1]) ? end - 1 : end;
  const pos = hit?.start ?? right;
  const stop = Math.min(right, hit?.end ?? right);
  return {
    before: (left ? "…" : "") + text.slice(left, pos),
    match: text.slice(pos, stop),
    after: text.slice(stop, right) + (right < text.length ? "…" : ""),
  };
}
