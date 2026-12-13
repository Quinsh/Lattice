import { needsPlainText } from "../markdownSafety.ts";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes, Text } from "mdast";
import type { AtomicNote } from "./types.ts";

export type Wikilink = { target: string; alias?: string; start: number; end: number };

// Offsets refer to the original Markdown so a caller can render links without
// rewriting the author’s source. Ignore code samples, escaped brackets, links
// and destinations. Avoid parsing notes with no candidate brackets.
export function parseWikilinks(markdown: string, parsed?: Nodes): Wikilink[] {
  if (!markdown.includes("[[") || needsPlainText(markdown)) return [];
  const links: Wikilink[] = [];
  function visit(node: Nodes) {
    if (node.type === "link" || node.type === "linkReference") return;
    if ("children" in node) {
      node.children.forEach(visit);
      return;
    }
    if (node.type !== "text" || !node.position) return;
    const start = node.position.start.offset ?? 0;
    const source = markdown.slice(start, node.position.end.offset);
    for (const match of source.matchAll(/\[\[([^\[\]|\r\n]+)(?:\|([^\[\]\r\n]*))?\]\]/g)) {
      const target = match[1].trim();
      const at = start + match.index!;
      let backslashes = 0;
      while (markdown[at - 1 - backslashes] === "\\") backslashes++;
      if (!target || backslashes % 2 !== 0) continue;
      const alias = match[2]?.trim();
      links.push({ target, ...(alias ? { alias } : {}), start: at, end: at + match[0].length });
    }
  }
  try {
    visit(parsed ?? fromMarkdown(markdown));
  } catch {
    // A pathological nesting depth can exceed mdast's stack. Do not infer
    // links from the raw fallback or prevent the rest of the Space opening.
    return [];
  }
  return links;
}

export function linkedText<T>(node: Pick<Text, "position" | "value">, source: string, links: ReadonlyMap<number, Wikilink>,
  render: (link: Wikilink | undefined, original: string) => T | undefined) {
  const start = node.position?.start.offset;
  if (start === undefined || !node.value.includes("[[")) return;
  const raw = source.slice(start, node.position?.end.offset);
  // The Markdown parser decodes escapes and entities. Match occurrences in
  // order, but only make the shared resolver's exact source offsets eligible.
  const pattern = /\[\[[^\[\]\r\n]+\]\]/g;
  const original = Array.from(raw.matchAll(pattern));
  const rendered = Array.from(node.value.matchAll(pattern));
  if (original.length !== rendered.length) return;
  const parts: (Text | T)[] = [];
  let cursor = 0;
  rendered.forEach((match, i) => {
    const part = render(links.get(start + original[i].index), match[0]);
    if (!part) return;
    if (cursor < match.index) {
      parts.push({ type: "text", value: node.value.slice(cursor, match.index) });
    }
    parts.push(part);
    cursor = match.index + match[0].length;
  });
  if (!cursor) return;
  if (cursor < node.value.length) parts.push({ type: "text", value: node.value.slice(cursor) });
  return parts;
}

function normalize(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function clean(value: string) {
  return value.trim().replace(/^(?:[-*+]\s+)?(?:\[[ xX]\]\s+)|^[-*+]\s+|^#{1,6}\s+/, "");
}

type Lookup = Map<string, AtomicNote | null>;

function register(index: Lookup, value: string, note: AtomicNote) {
  const key = normalize(value);
  if (!key) return;
  if (!index.has(key)) index.set(key, note);
  else if (index.get(key)?.id !== note.id) index.set(key, null);
}

/** One resolver for graph evidence, navigation and backlinks within one Space. */
export function createWikilinkIndex(notes: readonly AtomicNote[]) {
  const ids: Lookup = new Map();
  const titles: Lookup = new Map();
  const fullText: Lookup = new Map();
  const prefixes: Lookup = new Map();
  const incoming = new Map<string, AtomicNote[]>();
  const outgoing = new Map<string, Map<string, { note: AtomicNote; target: string }>>();

  for (const note of notes) {
    register(ids, note.id, note);
    const firstLine = (note.previewText || note.markdown || note.text).trim().split(/\r?\n/, 1)[0];
    register(titles, clean(firstLine), note);
    if (note.text !== firstLine) register(fullText, clean(note.text), note);
  }

  function resolve(target: string): AtomicNote | undefined {
    const key = normalize(target);
    if (ids.has(key)) return ids.get(key) ?? undefined;
    if (titles.has(key)) return titles.get(key) ?? undefined;
    if (fullText.has(key)) return fullText.get(key) ?? undefined;
    // Keep unambiguous shorthand used by older notes. [[Cat]] cannot force
    // links to “Category” or “Catch”, nor to two different “Cat …” notes.
    if (key.length < 3) return;
    if (!prefixes.has(key)) {
      let found: AtomicNote | null = null;
      for (const [title, note] of titles) {
        if (!title.startsWith(key) || /^[\p{L}\p{M}\p{N}_]/u.test(title.slice(key.length))) continue;
        if (!note || found) {
          found = null;
          break;
        }
        found = note;
      }
      prefixes.set(key, found);
    }
    return prefixes.get(key) ?? undefined;
  }

  for (const note of notes) {
    for (const { target } of parseWikilinks(note.markdown ?? note.text)) {
      const destination = resolve(target);
      if (!destination || destination.id === note.id) continue;
      const links = outgoing.get(note.id) ?? new Map();
      if (links.has(destination.id)) continue;
      links.set(destination.id, { note: destination, target });
      outgoing.set(note.id, links);
      const sources = incoming.get(destination.id) ?? [];
      sources.push(note);
      incoming.set(destination.id, sources);
    }
  }

  return {
    resolve,
    // A title lookup must never use ID, body or prefix matches. Two notes
    // with the same title deliberately have no single navigation target.
    title: (value: string) => titles.get(normalize(value)) ?? undefined,
    incoming: (id: string): readonly AtomicNote[] => incoming.get(id) ?? [],
    outgoing: (id: string): readonly AtomicNote[] =>
      Array.from(outgoing.get(id)?.values() ?? [], (link) => link.note),
    reference: (source: string, target: string) => outgoing.get(source)?.get(target)?.target,
  };
}
