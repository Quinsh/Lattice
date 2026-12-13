import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import { parseWikilinks } from "./engine/wikilinks.ts";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types.ts";
import type { TextEdit } from "./writing.ts";

export type LinkRange = { from: number; to: number; caret: number; query: string; cell?: true };

function openAt(probe: string, from: number) {
  return parseWikilinks(probe).some(link => link.start === from);
}

export function linkProbe() {
  // Scope one result to the open editor. Substituting the same placeholder
  // for a changing query leaves its Markdown context identical. Any edit on
  // either side (or another occurrence at a different offset) invalidates it.
  let prior: { probe: string; at: number; result: boolean } | undefined;
  return (probe: string, at: number) => {
    if (!prior || prior.at !== at || prior.probe !== probe) {
      prior = { probe, at, result: openAt(probe, at) };
    }
    return prior.result;
  };
}

function tableDelimiter(row: string) {
  return row.includes("|") && row.includes("-") && /^[\t >|:-]+$/.test(row);
}

function tableAbove(value: string, line: number) {
  // First cells need not have a leading pipe. Walk back to the delimiter
  // row, stopping at a blank line. Keep this scan linear on long documents.
  if (!line || value.lastIndexOf("|", line - 1) < 0) return false;
  while (line > 0) {
    const end = line - 1;
    line = end ? value.lastIndexOf("\n", end - 1) + 1 : 0;
    const row = value.slice(line, end).trim();
    if (!row) break;
    if (tableDelimiter(row)) return true;
  }
  return false;
}

export function openLinkRange(value: string, start: number, end: number, check = openAt): LinkRange | undefined {
  if (start !== end || start < 2 || value.length > 128 * 1024) return;
  const before = value.slice(Math.max(0, start - 98), start);
  const match = /\[\[([^\[\]\r\n|]{0,96})$/.exec(before);
  if (!match) return;
  const from = start - match[0].length;
  const closed = value.startsWith("]]", start);
  const to = closed ? start + 2 : start;
  // Pipes delimit GFM cells, including when the user has not finished
  // the current row. A first header cell can have its first pipe to
  // the right of the caret and the delimiter immediately below it.
  const line = value.lastIndexOf("\n", from - 1) + 1;
  const next = value.indexOf("\n", start);
  const rest = value.slice(start, next < 0 ? undefined : next);
  const cell = value.slice(line, from).replace(/\[\[[^\[\]\n]*\]\]/g, "").includes("|") ||
    tableAbove(value, line) || (next >= 0 && tableDelimiter(value.slice(next + 1).split("\n", 1)[0].trim()));
  // Never consume an existing title or alias to the right of the caret.
  if (!closed) {
    const tail = rest.split("[", 1)[0];
    if (tail.includes("]]")) return;
    if (tail.includes("|") && !(cell && /^[ \t]*\|/.test(tail))) return;
  }
  // Reuse the reader's parser to skip escaped examples, code and link text.
  const probe = value.slice(0, from) + "[[Target]]" + value.slice(to);
  if (!check(probe, from)) return;
  return { from, to, caret: start, query: match[1], ...(cell || /^[ \t]*\|/.test(rest) ? { cell: true } : {}) };
}

const fold = (text: string) => text.normalize("NFKC").trim().toLowerCase();

const gfmSyntax = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };
const pairedTildes = /~\S[^~]*~/;

export function matchingTitles(
  notes: readonly AtomicNote[], layout: WorkspaceLayoutFile, ownId: string, query: string,
) {
  const term = fold(query);
  const matches = [];
  for (const note of notes) {
    if (note.id === ownId || layout.notes[note.id]?.archivedAt) continue;
    const title = (note.previewText || note.text).split(/\r?\n/, 1)[0].trim();
    const key = fold(title);
    let at = key.indexOf(term);
    if (at < 0 && pairedTildes.test(key)) at = key.replaceAll("~", "").indexOf(term);
    if (!key || at < 0) continue;
    const record = layout.notes[note.id];
    matches.push({
      id: note.id, title, date: note.date, markdown: note.markdown,
      // Only a journal row can move under an existing ID. Dedicated files
      // already have an independent identity, including numbered revisions.
      journalHash: record?.legacyOverride && record.legacyLineHash === note.journalHash ? undefined : note.journalHash,
      detail: (note.previewText || note.text).slice(title.length, title.length + 94).trim().replace(/\s+/g, " "),
      rank: key === term ? 0 : at === 0 ? 1 : 2,
      order: record?.captureOrder ?? 0,
    });
  }
  return matches.sort((a, b) => a.rank - b.rank || b.order - a.order || a.id.localeCompare(b.id))
    .slice(0, 6).map(({ markdown, ...choice }) => {
      // Only check the shortlist. GFM strikes ~~words~~ but keeps literal
      // tildes in inline code. Leave aliases and other card text untouched.
      if (!markdown || !pairedTildes.test(choice.title)) return choice;
      const first = markdown.slice(0, 257).split(/\r?\n/, 1)[0];
      if (first.length > 256) return choice;
      const rendered = toString(fromMarkdown(first, gfmSyntax)).trim();
      if (rendered && rendered.replaceAll("~", "") === choice.title.replaceAll("~", "")) choice.title = rendered;
      return choice;
    });
}

export type LinkChoice = ReturnType<typeof matchingTitles>[number];

export function completeLink(range: LinkRange, choice: LinkChoice, value = ""): TextEdit {
  const { title, id } = choice;
  // A new draft or later rename can introduce a title collision at any
  // time. Autocomplete represents an explicit choice of a particular note.
  const destination = choice.journalHash ? id + "#" + choice.journalHash : id;
  const link = (label: string) => "[[" + destination + (label ? (range.cell ? "\\|" : "|") + label : "") + "]]";
  // Keep operators and identifiers intact. Fullwidth equivalents fold back
  // under NFKC when a literal bracket or cell separator would break the link.
  const fullwidth = (ch: string) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0);
  const alias = Array.from(title.slice(0, 144)).slice(0, 72).join("").trim()
    .replace(range.cell ? /[\[\]|]/g : /[\[\]]/g, fullwidth)
    // A later "and 4*y" or "and V~N" can turn a completed link into
    // emphasis or strikethrough. A run surrounded by spaces is literal.
    .replace(/\*+|~+/g, (run, at, text) => {
      if (/\s/.test(text.charAt(at - 1)) && /\s/.test(text.charAt(at + run.length))) return run;
      return fullwidth(run[0]).repeat(run.length);
    })
    // A code title can contain an entity that decodes into a bracket or newline.
    .replace(/&[#a-z0-9]+;/gi, entity =>
      /[\[\]\r\n]/.test(toString(fromMarkdown(entity))) ? "＆" + entity.slice(1) : entity);
  let insert = link(alias);
  // Check the remaining Markdown markers against adjacent text on acceptance.
  const markers = alias.match(/[<>_`]/g);
  if (markers) {
    const before = value.slice(0, range.from), after = value.slice(range.to);
    const surrounding = markers.some(mark =>
      before.includes(mark === ">" ? "<" : mark) || after.includes(mark === "<" ? ">" : mark));
    const source = surrounding ? before + insert + after : insert;
    const start = surrounding ? before.length : 0;
    if (!parseWikilinks(source).some(item => item.start === start && item.alias === alias)) {
      insert = link(alias.replace(/[<>_`]/g, fullwidth));
    }
  }
  const caret = range.from + insert.length;
  return { from: range.from, to: range.to, insert, selection: [caret, caret] };
}
