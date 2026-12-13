// Each offset is the Markdown list item's own source start, including for
// ordered lists, quoted tasks, loose paragraphs, and duplicate nested items.
export const task = /^(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ Xx])\](?=\s|$)/;
export function firstTask(source: string) {
  const match = /^(?:[ \t]*\r?\n)* {0,3}(?=[-*+])/.exec(source);
  if (!match) return;
  const at = match[0].length;
  const marker = task.exec(source.slice(at));
  return marker ? { at, checked: marker[1] !== " " } : undefined;
}

export function toggleTask(source: string, at: number): string {
  if (!Number.isSafeInteger(at) || at < 0) return source;
  const marker = task.exec(source.slice(at));
  if (!marker) return source;
  const index = at + marker[0].length - 2;
  return source.slice(0, index) + (marker[1] === " " ? "x" : " ") + source.slice(index + 1);
}
