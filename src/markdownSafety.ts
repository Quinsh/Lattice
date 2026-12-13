// A single adversarial or accidental paste must not exhaust the parser stack
// and prevent opening every other document. Keep the original source editable.
export function needsPlainText(markdown: string): boolean {
  // A chain of quote markers, even without spaces, nests one node per marker.
  // Extremely deep indented lists can cause the same recursion downstream.
  return /(?:>[ \t]*){128}|^[ \t]{512,}(?:[-*+]|\d+[.)])[ \t]|(?:(?:[-*+]|\d{1,9}[.)])[ \t]+){128}/m.test(markdown);
}
