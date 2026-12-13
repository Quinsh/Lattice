const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Match in display text, but always return UTF-16 offsets in the original.
// A decomposed accent, Korean syllable or CRLF may span several code units.
export function textRange(source: string, query: string) {
  const q = query.trim().normalize().toLowerCase().replace(/\s+/g, " ");
  if (!q) return;
  const nfc = source.normalize();
  const lower = nfc.toLowerCase();
  const text = lower.replace(/\s+/g, " ");
  let start = text.indexOf(q);
  if (start < 0) return;
  let end = start + q.length;
  if (lower.length !== text.length) {
    for (const space of lower.matchAll(/\s{2,}/g)) {
      if (space.index >= end) break;
      const skipped = space[0].length - 1;
      if (space.index < start) start += skipped;
      end += skipped;
    }
  }
  if (source === nfc && lower.length === nfc.length) return { start, end };

  // Only pay for a boundary map if normalization can change an offset.
  let offset = 0, originalStart = 0;
  for (const { segment, index } of graphemes.segment(source)) {
    if (offset <= start) originalStart = index;
    offset += segment.normalize().toLowerCase().length;
    if (offset >= end) return { start: originalStart, end: index + segment.length };
  }
}
