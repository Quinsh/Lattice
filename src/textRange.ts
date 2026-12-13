const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export type TextRange = { start: number; end: number };

// Match display text but return UTF-16 offsets in the original. Consume
// normalization and whitespace changes in order, even for thousands of hits.
export function* textRanges(source: string, query: string): Generator<TextRange> {
  const q = query.trim().normalize().toLowerCase().replace(/\s+/g, " ");
  if (!q) return;
  const nfc = source.normalize();
  const lower = nfc.toLowerCase();
  const text = lower.replace(/\s+/g, " ");
  const spaces = lower.length !== text.length ? lower.matchAll(/\s{2,}/g) : undefined;
  let gap = spaces?.next().value;
  let skipped = 0;
  function unfold(at: number) {
    while (gap && gap.index < at + skipped) {
      skipped += gap[0].length - 1;
      gap = spaces?.next().value;
    }
    return at + skipped;
  }

  // The first hit is usually enough for the reader. Map offsets lazily
  // when normalization changes length or a hit can split a displayed glyph.
  const parts = source !== nfc || lower.length !== nfc.length ||
    /[\u200d\p{M}\p{Emoji_Modifier}\p{Regional_Indicator}]/u.test(source)
    ? graphemes.segment(source)[Symbol.iterator]() : undefined;
  let offset = 0, originalStart = 0, originalEnd = 0;
  for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) {
    const start = unfold(at);
    const end = unfold(at + q.length);
    if (!parts) {
      yield { start, end };
      continue;
    }
    // One family emoji can contain several instances of the same symbol.
    if (start < offset) continue;
    while (offset < end) {
      const next = parts.next();
      if (next.done) return;
      const { segment, index } = next.value;
      if (offset <= start) originalStart = index;
      offset += segment.normalize().toLowerCase().length;
      originalEnd = index + segment.length;
    }
    yield { start: originalStart, end: originalEnd };
  }
}

export function textRange(source: string, query: string): TextRange | undefined {
  return textRanges(source, query).next().value;
}
