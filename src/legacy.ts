import { hashContent } from "./engine/embedder.ts";
import type { WorkspaceLayoutFile } from "./engine/types.ts";
import type { Files } from "./storage.ts";

export type LegacyConflict = {
  date: string;
  line: number;
  text: string;
  document?: string;
};

export const numberedDocument = /^\d{4}-\d\d-\d\d@(?:0|[1-9]\d*)$/;
const absentLineHash = hashContent("");
export const unverifiedLine = "Couldn’t verify the saved scratchpad line. Reload this Space or use Save as copy.";

// Use the original journal line, including its bullet and indentation. Blank
// and missing rows share the reservation used by standalone numbered files.
function lineHash(line?: string) {
  return line?.trim() ? hashContent(line.replace(/\r$/, "")) : absentLineHash;
}

export function numberedRow(id: string) {
  if (!numberedDocument.test(id)) return;
  const index = Number(id.slice(11));
  if (Number.isSafeInteger(index)) return index;
}

export function expectedLineHash(id: string, journal: string | null) {
  const index = numberedRow(id);
  if (index === undefined) throw new Error(unverifiedLine);
  return lineHash(journal?.split("\n")[index]);
}

// Early daily scratchpads used the physical, zero-based line number as an ID.
// Inserting a row can silently give another thought an override, pin or archive.
// Bind the old IDs without changing either Markdown file or guessing new IDs.
export function bindLegacyLines(files: Files, layout: WorkspaceLayoutFile) {
  const days: Files = {};
  const conflicts: LegacyConflict[] = [];
  let next = layout;
  for (const date of Object.keys(files)) {
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) continue;
    days[date] = files[date];
    files[date].split("\n").forEach((line, i) => {
      if (!line.trim()) return;
      const id = date + "@" + i;
      const record = layout.notes[id];
      if (!record) return;
      const hash = lineHash(line);
      if (record.legacyLineHash === hash) return;
      if (next === layout) next = { ...layout, notes: { ...layout.notes } };
      const overridden = Object.hasOwn(files, id);
      if (record.legacyLineHash && (record.pinned || record.archivedAt || overridden)) {
        conflicts.push({ date, line:i + 1, text:line, document:overridden ? id + ".md" : undefined });
        if (!overridden) {
          // This projection is read-only. An original's pin or archive can
          // never be applied to its replacement or removed from the disk.
          const { archivedAt, x, y, ...base } = record;
          next.notes[id] = { ...base, pinned: false };
        }
        return;
      }
      next.notes[id] = { ...record, legacyLineHash: hash };
    });
  }
  // A separate document can reserve an ID whose scratchpad row is blank
  // or beyond the end, even before that day exists. Record absence before an insertion can
  // silently disappear under the existing document (possibly archived).
  for (const id of Object.keys(files)) {
    if (!numberedDocument.test(id)) continue;
    const record = next.notes[id];
    if (!record || record.legacyLineHash) continue;
    if (next === layout) next = { ...layout, notes: { ...layout.notes } };
    next.notes[id] = { ...record, legacyLineHash: absentLineHash };
  }
  return { layout:next, days, conflicts };
}
