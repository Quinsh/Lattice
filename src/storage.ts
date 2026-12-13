import { writeBrowserSpace, type SpaceIdentity } from "./spaces.ts";
import { checklistState } from "./markdownTasks.ts";
import { needsPlainText } from "./markdownSafety.ts";
import { isDocumentTarget, linkedText, parseWikilinks, rememberLinkTargets, type Wikilink } from "./engine/wikilinks.ts";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import type { Nodes } from "mdast";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { browserFiles, writeBrowserFiles } from "./browserFiles.ts";
import { expectedLineHash, lineHash, unverifiedLine } from "./legacy.ts";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types.ts";
import {
  assertActiveDocument,
  clearBrowserLayout,
} from "./layoutStore.ts";

export function day() {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export type Files = Record<string, string>;
type TextView = {
  aliases?: { source: string; links: Map<number, Wikilink> };
  proseOnly?: boolean;
};
function multilineText(node: Nodes, view: TextView = {}): string {
  if (node.type === "break") return "\n";
  if (view.proseOnly && (node.type === "code" || node.type === "inlineCode" || node.type === "html")) return " ";
  const { aliases } = view;
  if (node.type === "text" && aliases) {
    const parts = linkedText(node, aliases.source, aliases.links,
      link => link?.alias ? { value: view.proseOnly ? "[[" + link.alias + "]]" : link.alias } : undefined);
    if (parts) return parts.map(part => part.value).join("");
  }
  if (!("children" in node)) return toString(node);
  return node.children
    .map((child, i, siblings) => {
      const previous = siblings[i - 1]?.position;
      const gap = previous && child.position
        ? Math.max(0, child.position.start.line - previous.end.line)
        : 0;
      return "\n".repeat(gap) + multilineText(child, view);
    })
    .join("");
}

function documentNote(id: string, markdown: string): AtomicNote {
  const raw = markdown.trim() || "Untitled note";
  const source = { id, date: id.slice(0, 10), markdown };
  const fallbackNote = () => ({ ...source, isTask: false, isCompleted: false,
    text: raw.replace(/\s+/g, " "), previewText: raw });
  if (needsPlainText(markdown)) return fallbackNote();
  try {
    const tree = fromMarkdown(markdown);
    const task = checklistState(markdown, tree);
    const links = parseWikilinks(markdown, tree);
    const note = { ...source, isTask: !!task, isCompleted: task?.completed ?? false,
      ...(task && task.total > 1 && { checklist: {
        checked: task.checked, total: task.total, firstChecked: task.firstChecked,
      } }),
      ...documentText(markdown, !!task, tree, links) };
    if (markdown.includes("[[")) rememberLinkTargets(note, links);
    return note;
  } catch {
    return fallbackNote();
  }
}

function documentText(markdown: string, isTask: boolean, tree: Nodes, parsed: Wikilink[]) {
  // Preserve word boundaries across list items and paragraph breaks. Flattening
  // a list with toString(list) concatenates the end of one item with the next.
  const clean = (text: string) => isTask
    ? text.trim().replace(/^\[[ \txX]\](?:\s+|$)/, "").trim() : text.trim();
  const text = clean(multilineText(tree));
  let preview = text;
  let embeddingText: string | undefined;
  let documentAliases: TextView["aliases"];
  // Stable ID targets belong in the Markdown and index. A card, title or
  // backlink can show the same readable alias as the reader.
  if (parsed.length && markdown.includes("|")) {
    const links = parsed.filter(l => l.alias);
    const aliases = (items: Wikilink[]) => ({ source: markdown, links: new Map(items.map(l => [l.start, l])) });
    const all = aliases(links);
    if (links.length) preview = clean(multilineText(tree, { aliases: all }));
    // Embed readable aliases in place of opaque IDs. Preserve ordinary title
    // links and code examples, even alongside generated links in one note.
    const documents = links.filter(l => isDocumentTarget(l.target));
    if (documents.length) {
      documentAliases = documents.length === links.length ? all : aliases(documents);
      const words = documentAliases === all ? preview : clean(multilineText(tree, { aliases: documentAliases }));
      embeddingText = words.replace(/\s+/g, " ");
    }
  }
  // Only the reference scorer needs prose without example addresses,
  // handles or tags. Retain the original link syntax and paragraph breaks.
  // A linked contact should have the same word count as [[Jane Doe]].
  // Keep brackets so a linked name cannot also create a shared-name edge.
  const prose = documentAliases || /[`<\t]|~~~| {4}/.test(markdown)
    ? clean(multilineText(tree, { proseOnly: true, aliases: documentAliases })) : text;
  const fallback = isTask
    ? markdown.replace(/^\s*(?:[-*+]|\d+[.)])\s+\[[ \txX]\](?:\s+|$)/, "").trim()
    : markdown.trim();
  return {
    text: text.replace(/\s+/g, " ") || fallback || "Untitled note",
    previewText: preview || undefined,
    ...(embeddingText && { embeddingText }),
    ...(prose !== preview && { contextText: prose }),
  };
}

export function parse(files: Files, previous?: readonly AtomicNote[], layout?: WorkspaceLayoutFile): AtomicNote[] {
  const prior = new Map(previous?.map((note) => [note.id, note]));
  const notes = new Map<string, AtomicNote>();
  function add(id: string, markdown: string, original?: string) {
    const existing = prior.get(id);
    // A plain row is identified by its current line, including its bullet.
    // Once edited, the separate file inherits the original saved binding.
    const record = layout?.notes[id];
    const journalHash = original !== undefined ? lineHash(original)
      : record?.legacyOverride && record.legacyLineHash !== lineHash() ? record.legacyLineHash : undefined;
    const revisionMissing = original !== undefined ? record?.legacyOverride : undefined;
    if (existing?.markdown === markdown && existing.journalHash === journalHash &&
        existing.revisionMissing === revisionMissing) {
      notes.set(id, existing);
      return;
    }
    const note: AtomicNote = documentNote(id, markdown);
    if (journalHash) note.journalHash = journalHash;
    if (revisionMissing) note.revisionMissing = true;
    notes.set(id, note);
  }
  // Keep old scratchpads intact. A document saved under its original line ID
  // supersedes just that entry, independent of filesystem enumeration order.
  for (const [date, body] of Object.entries(files)) {
    if (date.includes("@")) continue;
    body.split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      const markdown = /^\s*[-*]\s+\[[ \txX]\]/.test(line)
        ? line
        : line.replace(/^\s*[-*]\s+/, "");
      const id = date + "@" + i;
      if (Object.hasOwn(files, id)) add(id, files[id]);
      else add(id, markdown, line);
    });
  }
  for (const [id, markdown] of Object.entries(files)) {
    if (id.includes("@") && !notes.has(id)) add(id, markdown);
  }
  return [...notes.values()];
}
export function excerpt(text: string) {
  return text.length <= 140 ? text : text.slice(0, 137).trimEnd() + "…";
}
type SpaceFiles = {
  files: Files;
  warnings: string[];
  native?: { opened: string; raw: string | null; error: string | null };
};

export async function loadSpace(dir: string): Promise<SpaceFiles> {
  if (!isTauri()) return { files: browserFiles(dir), warnings: [] };
  const [files, warnings, opened, raw, error] =
    await invoke<[Files, string[], string, string | null, string | null]>("read_space", { dir });
  if (!opened) throw new Error("Reopen this Space to verify its folder.");
  return { files, warnings, native: { opened, raw, error } };
}

export async function load(dir: string) {
  return (await loadSpace(dir)).files;
}

// A scratchpad line is saved as its own file. Guard both the absent destination
// and the original scratchpad so an external line insertion cannot change its ID.
export async function save(dir: string, date: string, body: string, snapshot?: Files, identity: SpaceIdentity = {}) {
  const expected = snapshot?.[date] ?? null;
  const legacy = expected === null && /^\d{4}-\d{2}-\d{2}@\d+$/.test(date)
    ? date.slice(0, 10) : null;
  const expectedLegacy = legacy ? snapshot?.[legacy] ?? null : null;
  if (isTauri()) {
    await invoke("write_day", { dir, date, body, expected, expectedLegacy, opened: identity.opened });
    return;
  }
  await writeBrowserSpace(dir, identity, () => {
    const files = browserFiles(dir);
    if (snapshot && ((files[date] ?? null) !== expected ||
        (legacy && (files[legacy] ?? null) !== expectedLegacy))) {
      throw new Error("This note changed outside Lattice. Reopen the Space to see the latest copy.");
    }
    if (legacy && !snapshot && !Object.hasOwn(files, date)) throw new Error(unverifiedLine);
    if (snapshot || legacy) {
      assertActiveDocument(dir, date, legacy && snapshot ? expectedLineHash(date, expectedLegacy) : undefined);
    }
    const serialized = JSON.stringify({ ...files, [date]: body });
    writeBrowserFiles(dir, serialized);
  });
}

export async function eraseSpaceNotes(dir: string, expected: Files, expectedRaw?: string | null, identity: SpaceIdentity = {}) {
  if (isTauri()) {
    await invoke("erase_space_notes", { dir, expected, expectedRaw: expectedRaw ?? null, opened: identity.opened });
    return;
  }
  await writeBrowserSpace(dir, identity, () => {
    const current = browserFiles(dir);
    const ids = Object.keys(current);
    if (!ids.length || ids.length !== Object.keys(expected).length ||
        ids.some((id) => current[id] !== expected[id])) {
      throw new Error("Notes changed. Reopen this Space and try again.");
    }
    clearBrowserLayout(dir, expectedRaw, () => writeBrowserFiles(dir, null));
  });
}
