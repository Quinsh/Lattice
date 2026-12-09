const maxCharacters = 40;
const maxLines = 10;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function* wrapLines(text: string) {
  for (const paragraph of text.split(/\r\n?|\n/)) {
    let line: string[] = [];
    const content = paragraph.trim().replace(/\s+/g, " ");
    for (const { segment } of graphemes.segment(content)) {
      if (line.length === maxCharacters) {
        const space = segment === " " ? -1 : line.lastIndexOf(" ");
        if (space < 0) {
          yield line;
          line = [];
        } else {
          yield line.slice(0, space);
          line = line.slice(space + 1);
        }
      }
      if (line.length || segment !== " ") line.push(segment);
    }
    yield line;
  }
}

export function calendarPreview(text: string) {
  const lines: string[] = [];
  let lastLine: string[] = [];
  for (const line of wrapLines(text)) {
    if (lines.length === maxLines) {
      const end = lastLine.slice(0, maxCharacters - 3).join("").trimEnd();
      lines[maxLines - 1] = end + "...";
      break;
    }
    lines.push(line.join(""));
    lastLine = line;
  }
  return lines.join("\n");
}
