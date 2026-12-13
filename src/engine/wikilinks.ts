import { needsPlainText } from "../markdownSafety.ts";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes, Text } from "mdast";
import type { AtomicNote } from "./types.ts";

// Same document stem as the desktop reader, including numbered revisions.
const documentTarget = /^\d{4}-\d\d-\d\d@[a-f\d-]{1,36}(?:#[a-f\d]{16})?$/i;
const fileKey = (value: string) => value.normalize("NFKC").trim();
export function isDocumentTarget(target: string) {
  return documentTarget.test(fileKey(target));
}
export function journalTarget(target: string) {
  const key = fileKey(target);
  return key.includes("#") && documentTarget.test(key);
}
export type Wikilink = { target: string; alias?: string; start: number; end: number };

// The storage parser reuses unchanged notes. Cache just their raw targets,
// never an AST or a destination that could change on rename or archive.
const targetsByNote = new WeakMap<AtomicNote, { source: string; targets: string[] }>();
export function rememberLinkTargets(note: AtomicNote, links: readonly Wikilink[]) {
  const targets = links.map(link => link.target);
  targetsByNote.set(note, { source: note.markdown ?? note.text, targets });
  return targets;
}

// micromark drops a leading BOM before reporting every node position.
// Keep offsets in the original source for editing, links and highlights.
export function sourceOffset(source: string, offset: number) {
  return offset + (source.startsWith("\uFEFF") ? 1 : 0);
}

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
    const start = sourceOffset(markdown, node.position.start.offset ?? 0);
    const end = sourceOffset(markdown, node.position.end.offset ?? markdown.length);
    const source = markdown.slice(start, end);
    for (const match of source.matchAll(/\[\[([^\[\]|\r\n]+)(?:\|([^\[\]\r\n]*))?\]\]/g)) {
      // GFM table cells escape the alias separator. Resolve the same
      // destination before and after the Markdown renderer decodes it.
      const target = (match[2] === undefined ? match[1] : match[1].replace(/\\$/, "")).trim();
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
  render: (link: Wikilink | undefined, original: string) => T | undefined,
  fragment?: (text: Text, start: number, end?: number) => Text | T) {
  if (node.position?.start.offset === undefined || !node.value.includes("[[")) return;
  const start = sourceOffset(source, node.position.start.offset);
  const raw = source.slice(start, sourceOffset(source, node.position.end.offset ?? source.length));
  // Escaped brackets or character references can turn plain examples into
  // apparent links. Align individual brackets, then use only source pairs.
  const offsets = raw === node.value ? undefined : new Map<number, number>();
  if (offsets) {
    const rendered = node.value.matchAll(/[\[\]]/g);
    // CommonMark accepts up to seven decimal or six hex digits. Skip
    // escaped backslashes and ampersands before recognizing references.
    const brackets = /\\[\\&]|[\[\]]|&(?:[lr](?:brack|sqb)|#(?:0{0,5}9[13]|[xX]0{0,4}5[bBdD]));/g;
    for (const token of raw.matchAll(brackets)) {
      if (token[0][0] === "\\") continue;
      const bracket = rendered.next().value;
      if (!bracket || (token[0][0] !== "&" && token[0] !== bracket[0])) return;
      offsets.set(token.index, bracket.index);
    }
    if (!rendered.next().done) return;
  }
  const parts: (Text | T)[] = [];
  // A split fragment can repeat a hidden URL or ID. Keep its own range.
  // For escapes and entities only the start is safe as an editor caret.
  let cursor = 0, rawCursor = 0;
  function appendText(end: number, rawEnd: number) {
    if (end <= cursor) return;
    const text: Text = { type: "text", value: node.value.slice(cursor, end) };
    parts.push(fragment && text.value.trim()
      ? fragment(text, start + rawCursor, text.value === raw.slice(rawCursor, rawEnd) ? start + rawEnd : undefined)
      : text);
  }
  for (const match of raw.matchAll(/\[\[[^\[\]\r\n]+\]\]/g)) {
    const last = match.index + match[0].length - 1;
    const from = offsets?.get(match.index) ?? match.index;
    const end = (offsets?.get(last) ?? last) + 1;
    const part = render(links.get(start + match.index), node.value.slice(from, end));
    if (!part) continue;
    appendText(from, match.index);
    parts.push(part);
    cursor = end;
    rawCursor = last + 1;
  }
  if (!cursor) return;
  appendText(node.value.length, raw.length);
  return parts;
}

function normalize(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

// Document IDs identify file stems. A case-sensitive Space may contain
// both @ABCD and @abcd, even though ordinary titles match without case.
function targetKey(value: string) {
  const key = fileKey(value);
  return documentTarget.test(key) ? key : normalize(key);
}

function clean(value: string) {
  return value.trim().replace(/^(?:[-*+]\s+)?(?:\[[ xX]\]\s+)|^[-*+]\s+|^#{1,6}\s+/, "");
}

type Lookup = Map<string, AtomicNote | null>;

function register(index: Lookup, key: string, note: AtomicNote) {
  if (!key) return;
  if (!index.has(key)) index.set(key, note);
  else if (index.get(key)?.id !== note.id) index.set(key, null);
}

function destinations(notes: readonly AtomicNote[]) {
  const ids: Lookup = new Map();
  const caseVariants = new Set<string>();
  const titles: Lookup = new Map();
  const fullText: Lookup = new Map();
  const prefixes: Lookup = new Map();
  let sortedTitles: string[] | undefined;

  for (const note of notes) {
    const id = targetKey(note.id);
    register(ids, id, note);
    if (/[A-F]/.test(id)) caseVariants.add(id.toLowerCase());
    const firstLine = (note.previewText || note.markdown || note.text).trim().split(/\r?\n/, 1)[0];
    register(titles, normalize(clean(firstLine)), note);
    if (note.text !== firstLine) register(fullText, normalize(clean(note.text)), note);
  }

  function shorthand(key: string) {
    // Keep unambiguous shorthand used by older notes. [[Cat]] cannot force
    // links to “Category” or “Catch”, nor to two different “Cat …” notes.
    if (key.length < 3) return;
    if (!prefixes.has(key)) {
      let found: AtomicNote | null = null;
      // Missing links are common during incremental import. Select only
      // the matching prefix range using the same UTF-16 order as sort().
      const sorted = sortedTitles ??= [...titles.keys()].sort();
      let low = 0, high = sorted.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (sorted[mid] < key) low = mid + 1;
        else high = mid;
      }
      for (let i = low; i < sorted.length && sorted[i].startsWith(key); i++) {
        const title = sorted[i];
        if (/^[\p{L}\p{M}\p{N}_]/u.test(title.slice(key.length))) continue;
        const note = titles.get(title);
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

  function find(key: string): AtomicNote | undefined {
    if (ids.has(key)) {
      // A displaced line stays readable by title, but is never the missing
      // numbered file that owns this ID. Its own anchored link is distinct.
      const note = ids.get(key);
      return note && !note.revisionMissing ? note : undefined;
    }
    if (journalTarget(key)) {
      const [id, hash] = key.split("#");
      const row = ids.get(id);
      return row?.journalHash === hash.toLowerCase() ? row : undefined;
    }
    // A missing document ID must not silently become a title or prefix.
    if (documentTarget.test(key)) return;
    if (titles.has(key)) return titles.get(key) ?? undefined;
    if (fullText.has(key)) return fullText.get(key) ?? undefined;
    return shorthand(key);
  }

  return { find, titles, caseVariants, reserved: (key: string) => ids.get(key)?.revisionMissing };
}

export type WikilinkIndex = ReturnType<typeof createWikilinkIndex>;

/** Archived names still take part in disambiguation, but only active notes
 * can be destinations, backlink sources or graph endpoints. */
export function createWikilinkIndex(notes: readonly AtomicNote[], archived: readonly AtomicNote[] = []) {
  // A Space with no wikilinks should not need to scan its archive on save.
  let visible = archived.length ? undefined : destinations(notes);
  let combined = visible;
  const activeOnly = () => visible ??= destinations(notes);
  const all = () => combined ??= destinations([...notes, ...archived]);
  const hidden = new Set(archived.map(n => n.id));
  const active = (note?: AtomicNote | null) => note && !hidden.has(note.id) ? note : undefined;
  const incoming = new Map<string, AtomicNote[]>();
  const outgoing = new Map<string, Map<string, { note: AtomicNote; target: string }>>();
  const suppressed = new Map<string, string[]>();
  const missingRows = new Set<string>();
  let bomLinks = false, escapedAliases = false, missingIds = false, caseLinks = false;
  for (const note of notes) {
    const source = note.markdown ?? note.text;
    if (!source.includes("[[")) continue;
    const cached = targetsByNote.get(note);
    const parsed = cached?.source === source ? cached.targets : rememberLinkTargets(note, parseWikilinks(source));
    if (parsed.length && source.startsWith("\uFEFF")) bomLinks = true;
    if (parsed.length && source.includes("\\|")) escapedAliases = true;
    for (const target of parsed) {
      const key = targetKey(target);
      const resolved = all().find(key);
      // Retire positions from the old folded-ID resolver only where an
      // explicit target or its former match used uppercase letters.
      if (/[A-F]/.test(key) || all().caseVariants.has(key)) caseLinks = true;
      if (!resolved && (journalTarget(key) || all().reserved(key))) missingRows.add(key);
      else if (!resolved && documentTarget.test(key)) missingIds = true;
      const destination = active(resolved);
      if (!destination && archived.length) {
        // Existing saved layouts used active-only lookup. Invalidate only
        // layouts where that rule actually contributed a spurious edge.
        const prior = activeOnly().find(key);
        if (prior && prior.id !== note.id) {
          const pair = [note.id, prior.id].sort();
          suppressed.set(JSON.stringify(pair), pair);
        }
      }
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

  const layoutChanges = [...suppressed.values()].filter(([a, b]) => !outgoing.get(a)?.has(b) && !outgoing.get(b)?.has(a));
  // Older readers could miss a link at the end of a BOM-prefixed paragraph.
  // Refresh only affected layouts, keeping all reusable embeddings.
  if (bomLinks) layoutChanges.push(["bom-links"]);
  if (escapedAliases) layoutChanges.push(["escaped-aliases"]);
  if (missingIds) layoutChanges.push(["missing-ids"]);
  if (caseLinks) layoutChanges.push(["case-sensitive-ids"]);
  // A raw bullet or indentation change can leave preview text identical.
  if (missingRows.size) layoutChanges.push(["missing-rows", ...Array.from(missingRows).sort()]);
  return {
    resolve: (target: string) => active(all().find(targetKey(target))),
    isArchived: (target: string) => {
      const note = all().find(targetKey(target));
      return !!note && hidden.has(note.id);
    },
    layoutKey: layoutChanges.length ? layoutChanges.sort() : undefined,
    // Search still prioritizes a unique visible title, without ID or prefix matches.
    title: (value: string) => activeOnly().titles.get(normalize(value)) ?? undefined,
    incoming: (id: string): readonly AtomicNote[] => incoming.get(id) ?? [],
    outgoing: (id: string): readonly AtomicNote[] =>
      Array.from(outgoing.get(id)?.values() ?? [], (link) => link.note),
    reference: (source: string, target: string) => outgoing.get(source)?.get(target)?.target,
  };
}
