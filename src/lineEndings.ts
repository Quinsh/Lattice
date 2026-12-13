export function editorText(source: string): string {
  return source.replace(/\r\n?/g, "\n");
}

// A textarea exposes LF even for CRLF and CR files. Its value is compared
// with the last save, so several disjoint edits can be present at once.
export function authoredText(original: string, value: string): string {
  if (!original.includes("\r")) return value;
  const endings = original.match(/\r\n?|\n/g)!;
  if (endings.every(end => end === endings[0])) return value.replaceAll("\n", endings[0]);

  const normalized = editorText(original);
  if (normalized === value) return original;
  const before = normalized.split("\n");
  const after = value.split("\n");
  let oldStart = 0, newStart = 0;
  let oldEnd = before.length, newEnd = after.length;

  function emit(source: number) {
    const line = newStart++;
    if (line === after.length - 1) return;
    const end = endings[Math.max(0, Math.min(source, endings.length - 1))];
    // Deleting the text between a CR and an LF must not turn two visible
    // line breaks into one CRLF.
    after[line] += !after[line] && end === "\n" && after[line - 1]?.endsWith("\r") ? "\r\n" : end;
  }

  function changedUntil(i: number, j: number) {
    // Preserve the terminator of the last changed line when splitting or
    // joining lines. Pure insertions borrow the preceding line's ending.
    const first = oldStart < i ? oldStart : i - 1;
    while (newStart < j) emit(Math.max(first, i - (j - newStart)));
    oldStart = i;
  }

  while (oldStart < oldEnd && newStart < newEnd && before[oldStart] === after[newStart]) {
    emit(oldStart++);
  }
  while (oldEnd > oldStart && newEnd > newStart && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (oldEnd - oldStart > 1 && newEnd > newStart) {
    // Match unchanged lines in order, including repeated Markdown when the
    // same number of copies survives. No diff matrix or repeated searches.
    const sources = new Map<string, { lines: number[]; count: number; next: number }>();
    for (let i = oldStart; i < oldEnd; i++) {
      const entry = sources.get(before[i]);
      if (entry) entry.lines.push(i);
      else sources.set(before[i], { lines: [i], count: 0, next: 0 });
    }
    for (let j = newStart; j < newEnd; j++) {
      const entry = sources.get(after[j]);
      if (entry) entry.count++;
    }
    for (let j = newStart; j < newEnd; j++) {
      const entry = sources.get(after[j]);
      if (!entry || entry.count !== entry.lines.length) continue;
      const i = entry.lines[entry.next++];
      if (i < oldStart) continue;
      changedUntil(i, j);
      emit(oldStart++);
    }
  }
  changedUntil(oldEnd, newEnd);
  while (oldStart < before.length) emit(oldStart++);
  return after.join("");
}
